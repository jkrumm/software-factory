import { createHmac, randomBytes } from 'node:crypto'
import type { SQL } from 'bun'
import * as z from 'zod'
import { ISSUE_KINDS, namedPaths, PLAN_SHIPPED_OUTCOMES, standingOf, holdKindOf } from '@software-factory/contract'
import { legacyServed } from '@software-factory/contract/plan-folder'
import type { ChainEdge, ChainModel, ChainNode } from '@software-factory/contract'
import { everyFiledRow } from '../adapters/postgres/filed-rows.ts'
import type { IssueId } from '../kernel/ids.ts'
import { type PlanEventKind, planStatus } from '../kernel/plan-status.ts'
import { reusesKey, storedRef } from '../kernel/row-facts.ts'
import { overlapsOf } from './chain-paths.ts'
import { readFiledTexts } from './filed-text.ts'
import { readLater } from './plan-later.ts'
import { readFolderRows, servedRows } from './plan-rows.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { askingOf, waitsOnOwner } from './waits-on-owner.ts'
import type { QueueReasons } from './flow.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import { namedChange } from './short-name.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO, REDACTED_TITLE } from './work.ts'

const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string(),
  name: z.string().nullable(),
  wait_reason: z.string().nullable(),
  kind: z.string().nullable(),
  since: z.date().nullable(),
  /** a filed date (`issue new --not-before`); only the open read selects it */
  not_before: z.string().nullish(),
  /** how a closed Issue closed; only the closed-blocker read selects it */
  outcome: z.string().nullish(),
  ended: z.string().nullish(),
})

/** What counts as shipped for a row that needs it (`after_needs: shipped`). */
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

const kindOf = (kind: string | null | undefined): ChainNode['issueKind'] =>
  ISSUE_KINDS.find((known) => known === kind) ?? 'chore'

/** The instant of a `not_before` value, in UTC where it names no offset. Same rule as `notBeforeMs` in the planning domain; read/ may import only types from a domain (scripts/boundaries.ts), so the rule is repeated here. */
export function notBeforeMs(value: string): number {
  const hasOffset = /(Z|[+-]\d{2}:\d{2})$/.test(value)
  return Date.parse(value.includes('T') && !hasOffset ? `${value}Z` : value)
}

const EdgeRow = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  satisfied_at: z.date().nullable(),
  kind: z.string(),
  days: z.number().nullable(),
  held_at: z.date().nullable(),
})
const WaitRow = z.object({ id: z.string(), after: z.array(z.string()) })

/** The parts of a stored plan the chain shows; a plan that does not parse shows no rows. */
const Plan = z.object({
  rows: z.array(
    z.object({
      key: z.string(),
      title: z.string().optional(),
      name: z.string().optional(),
      kind: z.string().optional(),
      repo: z.string().optional(),
      after: z.array(z.string()).optional(),
      after_needs: z.string().optional(),
      not_before: z.string().optional(),
      after_days: z.number().int().optional(),
      issue: z.number().int().optional(),
      facts: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
})
const PlanProject = z.object({ name: z.string(), yaml_name: z.string(), plan: z.unknown() })

const rowId = (project: string, key: string): string => `row:${project}:${key}`

/** Keys the opaque id of a hidden row: a reader who guesses a project and a key cannot confirm it. Stable while the server runs. */
const OPAQUE_KEY = randomBytes(32)

const NoteRow = z.object({ issue_id: z.string(), kind: z.string(), text: z.string().nullable() })

/**
 * The facts notes of each open Issue, oldest first: what was recorded while it settled (what it was filed with), and the
 * planning pass's later notes of a row's changed facts. An amend holds all before it, so it begins the list again and the
 * Issue is in `amended`.
 */
async function readFactsNotes(sql: SQL): Promise<{ notes: Map<string, string[]>; amended: Set<string> }> {
  const rows: unknown[] = await sql`
    SELECT n.issue_id, n.kind, n.payload->>'text' AS text
    FROM factory.issue_events n JOIN factory.issues i ON i.id = n.issue_id AND i.state <> 'closed'
    WHERE n.result = 'applied' AND (n.kind = 'amended' OR (n.kind = 'noted' AND (
      (n.actor = 'factory' AND n.payload->>'text' LIKE 'Plan row % changed.%')
      OR NOT EXISTS (
        SELECT 1 FROM factory.issue_events s
        WHERE s.issue_id = n.issue_id AND s.kind = 'settled' AND s.result = 'applied' AND s.version < n.version
      ))))
    ORDER BY n.issue_id, n.version`
  const notes = new Map<string, string[]>()
  const amended = new Set<string>()
  for (const raw of rows) {
    const { issue_id, kind, text } = NoteRow.parse(raw)
    if (kind === 'amended') amended.add(issue_id)
    notes.set(issue_id, [...(kind === 'amended' ? [] : (notes.get(issue_id) ?? [])), text ?? ''])
  }
  return { notes, amended }
}

/** The `project:key` of each stored row that reuses the key of a closed Issue (`reusesKey`). */
export async function reusedRows(
  sql: SQL,
  plans: readonly { project: string; row: Parameters<typeof reusesKey>[0] }[],
  filedIssue: ReadonlyMap<string, string>,
): Promise<Set<string>> {
  const mine = plans.flatMap(({ project, row }) => {
    const ref = `${project}:${row.key}`
    const id = filedIssue.get(ref) as IssueId | undefined
    return id ? [{ ref, row, id }] : []
  })
  if (mine.length === 0) return new Set()
  const closed: { id: string }[] = await sql`
    SELECT id FROM factory.issues WHERE state = 'closed' AND id IN ${sql(mine.map((m) => m.id))}`
  const texts = await readFiledTexts(
    sql,
    closed.map((row) => row.id as IssueId),
    new Map(mine.map(({ row, id }) => [id, row.title ?? row.key] as const)),
  )
  return new Set(
    mine.flatMap(({ ref, row, id }) => {
      const text = texts.get(id)
      return text && reusesKey(row, text) ? [ref] : []
    }),
  )
}

/** A chain already read, with the words of the given work repos gone. */
export type RedactedChain = (openProjects: Awaited<ReturnType<typeof loadOpenProjects>>) => ChainModel

/**
 * The chain across projects: the open Issues and the plan rows not yet filed as nodes (a closed blocker appears when an
 * edge names it), the `after` edges with whether the blocker has closed, and per queued node the nodes blocking it now.
 * Read-only SQL.
 */
export async function readChain(
  sql: SQL,
  now: Date,
  options: {
    /** the read token: a work repo's words go */ redact?: boolean
    /** why each queued Issue stays queued */ queue?: QueueReasons
    /** the role table's lead row, for the seat of an Issue with no lead yet */ seatTable?: SeatTable
    /** the paths each node's facts name, and the overlaps between open nodes */ paths?: boolean
    /** told how to give this read without the work repos' words, so a reader of both reads the chain once */
    onRedactable?: (redactedFor: RedactedChain) => void
    /** told which rows this read serves from plan folders, and how it resolves a ref of a project's rows */
    onPlans?: (plans: {
      /** `project:key` of each folder row served: not one whose key the legacy file holds */
      folderRows: ReadonlySet<string>
      /** the node a ref names; null for a row no plan holds */
      resolve: (project: string, ref: string) => string | null
    }) => void
  } = {},
): Promise<ChainModel> {
  const openProjects = options.redact ? await loadOpenProjects(sql) : []
  const hidden = (repo: string): boolean => options.redact === true && isWorkRepo(repo, openProjects)
  const parse = <T extends z.ZodType>(schema: T, rows: unknown[]): z.output<T>[] => rows.map((raw) => schema.parse(raw))
  // independent reads of one answer: they go out together, so it waits for the slowest and not for their sum
  const [openRows, storedRows, waitRows, gateRows, pendingRows, filedRows, projectRows, folderRows, planEvents, later] =
    await Promise.all([
      sql`
    SELECT i.id, i.repo, i.state, i.wait_reason, f.payload->>'title' AS title, i.name, f.payload->>'notBefore' AS not_before,
      COALESCE((SELECT k.payload->>'kind' FROM factory.issue_events k WHERE k.issue_id = i.id AND k.kind = 'settled' AND k.result = 'applied' ORDER BY k.version DESC LIMIT 1), f.payload->>'kind') AS kind, COALESCE(s.at, f.at) AS since
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    LEFT JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state
      ORDER BY x.version DESC LIMIT 1
    ) s ON true
    WHERE i.state <> 'closed' ORDER BY i.id` as Promise<unknown[]>,
      sql`
    SELECT e.issue_id, e.after_issue, e.satisfied_at, e.kind, e.days, e.held_at
    FROM factory.planning_edges e JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
    WHERE e.kind IN ('after', 'needs')` as Promise<unknown[]>,
      sql`
    SELECT i.id, e.wait->'after' AS after
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    WHERE i.state = 'waiting' AND i.wait_reason = 'dependency'` as Promise<unknown[]>,
      sql`
    SELECT g.issue_id, g.kind, g.ref, g.passed_at IS NOT NULL AS passed
    FROM factory.planning_gates g JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
    ORDER BY g.issue_id, g.kind, g.ref` as Promise<{ issue_id: string; kind: string; ref: string; passed: boolean }[]>,
      // a row file's wait on a row that has no Issue yet: the last event of the pair is `added` (`PendingEdge`)
      sql`
    SELECT p.issue_id, p.target FROM (
      SELECT DISTINCT ON (issue_id, target, kind) issue_id, target, kind, op
      FROM factory.edge_events WHERE position(':' in target) > 0
      ORDER BY issue_id, target, kind, id DESC
    ) p JOIN factory.issues i ON i.id = p.issue_id AND i.state <> 'closed'
    WHERE p.op = 'added' AND p.kind IN ('after', 'needs')` as Promise<{ issue_id: string; target: string }[]>,
      everyFiledRow(sql),
      sql`
    SELECT name, COALESCE(project->>'name', name) AS yaml_name, plan FROM factory.planning_projects ORDER BY name` as Promise<
        unknown[]
      >,
      readFolderRows(sql),
      sql`
    SELECT plan_id, kind FROM factory.plan_events ORDER BY id` as Promise<{ plan_id: string; kind: PlanEventKind }[]>,
      readLater(sql),
    ])
  // by plan once: every folder row asks for its plan's events
  const eventsOfPlan = Map.groupBy(planEvents, (event) => event.plan_id)
  const open = parse(IssueRow, openRows)
  const stored = parse(EdgeRow, storedRows)
  const waits = parse(WaitRow, waitRows)
  const projects = parse(PlanProject, projectRows)

  const issues = new Map(open.map((row) => [row.id, row]))
  // its own copy: reused keys are deleted from it below
  const filedIssue = new Map(filedRows)
  // The edges between Issues: the stored ones and the leads' dependency waits.
  // The chain is about waits, so `follows` and `supersedes` are not in it: a screen would show one as a wait that is done.
  // A stored edge reads as closed when it is satisfied, or when it is an
  // `after` edge without a hold and its blocker has closed. A broken edge (`held_at`) and a `needs` or `days` edge not yet
  // released are held: a closed blocker does not satisfy them.
  const blockers: { issue: string; after: string; satisfied: boolean; held: boolean }[] = [
    ...stored.map((row) => ({
      issue: row.issue_id,
      after: row.after_issue,
      satisfied: row.satisfied_at !== null,
      held: row.satisfied_at === null && (row.held_at !== null || row.kind === 'needs' || row.days !== null),
    })),
    ...waits.flatMap((wait) => wait.after.map((after) => ({ issue: wait.id, after, satisfied: false, held: false }))),
  ]

  // The rows not yet filed, with the node or Issue each `after` names.
  /** the folder rows that are not filed, and why */
  const blocked = new Map<string, NonNullable<ChainNode['rowBlock']>>()
  const rowGates = new Map<string, NonNullable<ChainNode['gates']>>()
  const served = new Set<string>()
  const plans = projects.flatMap((project) => {
    const parsed = project.plan == null ? null : Plan.safeParse(project.plan)
    const legacy = parsed?.success ? parsed.data.rows : []
    const folder = servedRows(folderRows.get(project.name), new Set(legacy.map((row) => row.key)))
    for (const { row } of folder) served.add(`${project.name}:${row.key}`)
    for (const { row, plan, error, file } of folder) {
      const ref = `${project.name}:${row.key}`
      const id = `${project.name}/${plan}`
      const status = later.has(id) ? 'later' : planStatus(eventsOfPlan.get(id) ?? [])
      if (error !== null) blocked.set(ref, 'invalid')
      else if (status === 'later' || status === 'closed') blocked.set(ref, status)
      const gates = (file?.gates ?? []).flatMap((gate) => {
        if ('date' in gate) {
          const date = notBeforeMs(gate.date)
          return row.not_before === undefined && date > now.getTime()
            ? [
                {
                  kind: 'date',
                  ref: new Date(date).toISOString(),
                  passed: false,
                },
              ]
            : []
        }
        const kind = 'owner' in gate ? 'owner' : 'release' in gate ? 'release' : 'pr'
        const value = 'owner' in gate ? gate.owner : 'release' in gate ? gate.release : gate.pr
        return [{ kind, ref: value, passed: false }]
      })
      if (gates.length > 0) rowGates.set(ref, gates)
    }
    return [...legacyServed(legacy), ...folder].map(({ row }) => ({
      project: project.name,
      row: row.after ? { ...row, after: row.after.map((ref) => storedRef(project.name, project.yaml_name, ref)) } : row,
    }))
  })
  // A row whose key was filed for another row that has closed has no Issue of its own (`rowStatuses`).
  const reused = await reusedRows(sql, plans, filedIssue)
  for (const ref of reused) filedIssue.delete(ref)
  const unfiled = plans.filter(
    ({ project, row }) => row.issue === undefined && !filedIssue.has(`${project}:${row.key}`),
  )
  const known = new Set(plans.map(({ project, row }) => `${project}:${row.key}`))
  const unfiledIds = new Set(unfiled.map(({ project, row }) => rowId(project, row.key)))
  // by ref, the first row of a key: every edge of every row resolves here, too often to search the rows each time
  const byRef = new Map(plans.toReversed().map((plan) => [`${plan.project}:${plan.row.key}`, plan]))
  const resolve = (project: string, ref: string): string | null => {
    const full = ref.includes(':') ? ref : `${project}:${ref}`
    if (!known.has(full)) return null
    const [owner, ...rest] = full.split(':')
    const key = rest.join(':')
    const plan = byRef.get(full)
    if (plan?.row.issue !== undefined) return `issue_${plan.row.issue}`
    return filedIssue.get(full) ?? rowId(owner ?? project, key)
  }
  options.onPlans?.({
    folderRows: served,
    resolve: (project, written) => {
      const yamlName = projects.find((p) => p.name === project)?.yaml_name ?? project
      return resolve(project, storedRef(project, yamlName, written))
    },
  })
  const rowEdges = unfiled.flatMap(({ project, row }) =>
    (row.after ?? []).flatMap((ref) => {
      const to = resolve(project, ref)
      return to ? [{ from: rowId(project, row.key), to }] : []
    }),
  )

  // A closed blocker is shown when an edge names it.
  const missing = [
    ...new Set(
      [...blockers.map((b) => b.after), ...rowEdges.map((e) => e.to)].filter(
        (id) => id.startsWith('issue_') && !issues.has(id),
      ),
    ),
  ]
  const closedRows: unknown[] =
    missing.length === 0
      ? []
      : await sql`
          SELECT i.id, i.repo, i.state, i.wait_reason, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome, i.outcome AS ended, COALESCE(f.payload->>'title', i.id) AS title, i.name,
            COALESCE((SELECT k.payload->>'kind' FROM factory.issue_events k WHERE k.issue_id = i.id AND k.kind = 'settled' AND k.result = 'applied' ORDER BY k.version DESC LIMIT 1), f.payload->>'kind') AS kind, COALESCE(s.at, f.at) AS since
          FROM factory.issues i
          LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
          LEFT JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state
      ORDER BY x.version DESC LIMIT 1
    ) s ON true
          WHERE i.id IN ${sql(missing)}`
  const closed = parse(IssueRow, closedRows)
  for (const row of closed) issues.set(row.id, row)

  const isClosed = (id: string): boolean => issues.get(id)?.state === 'closed'
  const edges: ChainEdge[] = [
    ...blockers
      .filter((b) => issues.has(b.after))
      .map((b) => ({ from: b.issue, to: b.after, closed: b.satisfied || (!b.held && isClosed(b.after)) })),
    ...rowEdges.map((e) => ({ ...e, closed: isClosed(e.to) })),
    // an Issue held by a row not filed yet: the row's node, while the chain shows it
    ...pendingRows.flatMap((p) => {
      const [owner, ...rest] = p.target.split(':')
      const to = rowId(owner ?? '', rest.join(':'))
      return issues.has(p.issue_id) && unfiledIds.has(to) ? [{ from: p.issue_id, to, closed: false }] : []
    }),
  ]
  // One edge per pair: an open one wins over a closed one, such as a satisfied `after` beside an open `needs`.
  const pairs = new Map<string, ChainEdge>()
  for (const edge of edges) {
    const pair = `${edge.from}>${edge.to}`
    if (pairs.get(pair)?.closed !== false) pairs.set(pair, edge)
  }
  const unique = [...pairs.values()]

  // the edges and gates by node once: a filter per node over every edge was the chain's dominant part
  const outgoing = Map.groupBy(unique, (edge) => edge.from)
  const gatesOfIssue = Map.groupBy(gateRows, (gate) => gate.issue_id)
  const waiting = open.filter((row) => row.state === 'waiting')
  const asking = await askingOf(
    sql,
    waiting.map((row) => row.id),
  )
  const seats = await readLeadSeats(sql, [...issues.keys()], options.seatTable)
  const usedClosed = new Set(unique.flatMap((edge) => [edge.from, edge.to]))
  const issueNodes = [...issues.values()]
    .filter((row) => row.state !== 'closed' || usedClosed.has(row.id))
    .map((row): ChainNode => {
      const standing = {
        state: row.state,
        waitReason: row.wait_reason,
        queueKind: holdKindOf(options.queue?.get(row.id)),
      }
      const gates = (gatesOfIssue.get(row.id) ?? []).map(({ kind, ref, passed }) => ({ kind, ref, passed }))
      return {
        id: row.id,
        kind: 'issue',
        ...(gates.length > 0 ? { gates } : {}),
        repo: row.repo,
        ...namedChange(row.name, row.title, row.repo),
        state: row.state,
        stands: standingOf(standing),
        planned: null,
        issueKind: kindOf(row.kind),
        since: row.since?.toISOString() ?? null,
        waitReason: row.wait_reason,
        ...(row.ended ? { ended: row.ended } : {}),
        ...(row.state === 'waiting'
          ? { onOwner: waitsOnOwner({ state: row.state, waitReason: row.wait_reason, asking: asking.has(row.id) }) }
          : {}),
        // a queued Issue's date while it is ahead: past it, nothing about it is dated
        notBefore:
          row.state === 'queued' && row.not_before && Date.parse(row.not_before) > now.getTime()
            ? row.not_before
            : null,
        seat: seats.get(row.id) ?? null,
      }
    })
  const rowNodes = unfiled.map(({ project, row }): ChainNode => {
    // the `after_days` window ends that many days after the latest close among the row's blockers (once all are closed)
    const mine = outgoing.get(rowId(project, row.key)) ?? []
    const windowEnd =
      row.after_days === undefined || mine.some((edge) => !edge.closed)
        ? 0
        : Math.max(0, ...mine.map((edge) => issues.get(edge.to)?.since?.getTime() ?? 0)) + row.after_days * 86_400_000
    const ref = `${project}:${row.key}`
    const until = Math.max(row.not_before === undefined ? 0 : notBeforeMs(row.not_before), windowEnd)
    // `after_needs: shipped`: a blocker that closed without shipping holds the row for good (RS14 amendment)
    const held =
      row.after_needs === 'shipped' &&
      mine.some((edge) => {
        const outcome = issues.get(edge.to)?.outcome
        return edge.closed && outcome != null && !SHIPPED.has(outcome)
      })
    const taken = reused.has(ref) || blocked.has(ref)
    const waiting = taken || held || mine.some((edge) => !edge.closed) || until > now.getTime()
    return {
      id: rowId(project, row.key),
      kind: 'row',
      ...(blocked.has(ref) ? { rowBlock: blocked.get(ref) } : {}),
      ...(rowGates.has(ref) ? { gates: rowGates.get(ref) } : {}),
      repo: row.repo ?? project,
      ...namedChange(row.name, row.title ?? row.key, row.repo ?? project),
      state: waiting ? 'waiting' : 'filable',
      stands: null,
      planned: !waiting ? 'due' : taken || held || mine.some((edge) => !edge.closed) ? 'issue' : 'date',
      issueKind: kindOf(row.kind ?? 'feature'),
      since: null,
      waitReason: null,
      notBefore: until === 0 ? null : new Date(until).toISOString(),
      seat: null,
    }
  })

  const blocking: Record<string, string[]> = {}
  for (const node of issueNodes) {
    if (node.state !== 'queued' && !(node.state === 'waiting' && node.waitReason === 'dependency')) continue
    blocking[node.id] = (outgoing.get(node.id) ?? []).filter((edge) => !edge.closed).map((edge) => edge.to)
  }
  // A hint for a planner: nothing here adds an edge or holds a node.
  let nodes = [...issueNodes, ...rowNodes]
  let shared: Pick<ChainModel, 'overlaps' | 'hot'> = {}
  if (options.paths) {
    // an Issue's latest facts are its amended ones, else its row's while the stored plan holds it, else its facts notes
    const read = await readFactsNotes(sql)
    const facts = new Map<string, unknown>(read.notes)
    for (const { project, row } of plans) {
      const id = row.issue === undefined ? filedIssue.get(`${project}:${row.key}`) : `issue_${row.issue}`
      if (id !== undefined && row.facts !== undefined && !read.amended.has(id)) facts.set(id, row.facts)
    }
    for (const { project, row } of unfiled) facts.set(rowId(project, row.key), row.facts)
    // the repo each node is in, for the open ones the reader may see: nothing else has paths
    const readable = new Map<string, string>([
      ...open.filter((row) => !hidden(row.repo)).map((row) => [row.id, row.repo] as const),
      ...unfiled
        .filter(({ project, row }) => !hidden(project) && !hidden(row.repo ?? project))
        .map(({ project, row }) => [rowId(project, row.key), row.repo ?? project] as const),
    ])
    nodes = nodes.map((node) => ({ ...node, paths: readable.has(node.id) ? namedPaths(facts.get(node.id)) : [] }))
    shared = overlapsOf(
      nodes.flatMap((node) => {
        const repo = readable.get(node.id)
        return repo === undefined ? [] : [{ id: node.id, repo, paths: node.paths ?? [] }]
      }),
    )
  }
  const read: ChainModel = { at: now.toISOString(), nodes, edges: unique, blocking, ...shared }
  const redactedFor: RedactedChain = (openProjects) => redacted(read, unfiled, openProjects)
  // paths were made of what this caller reads, so a chain that holds them is offered to no other
  if (!options.paths) options.onRedactable?.(redactedFor)
  return options.redact ? redactedFor(openProjects) : read
}

/**
 * A node of a work repo keeps its place and loses its words: its repo, its titles and its gates' refs. A row's id carries
 * its project's name and its key, so it becomes an opaque one everywhere it appears, and a row of a work project is
 * hidden whatever repo it files in. Paths and overlaps are passed through: those a chain holds
 * were made of the nodes its own caller could read.
 */
function redacted(
  chain: ChainModel,
  unfiled: readonly { project: string; row: { key?: string | undefined; repo?: string | undefined } }[],
  openProjects: Awaited<ReturnType<typeof loadOpenProjects>>,
): ChainModel {
  const hidden = (repo: string): boolean => isWorkRepo(repo, openProjects)
  const hiddenRows = new Set(
    unfiled
      .filter(({ project, row }) => hidden(project) || hidden(row.repo ?? project))
      .map(({ project, row }) => rowId(project, row.key ?? '')),
  )
  const idOut = (id: string): string =>
    hiddenRows.has(id) ? `row:${createHmac('sha256', OPAQUE_KEY).update(id).digest('hex').slice(0, 12)}` : id
  return {
    ...chain,
    nodes: chain.nodes.map((node): ChainNode => {
      const id = idOut(node.id)
      if (!hiddenRows.has(node.id) && !(node.repo !== null && hidden(node.repo))) return { ...node, id }
      return {
        ...node,
        id,
        ...(node.gates ? { gates: node.gates.map((gate) => ({ ...gate, ref: null })) } : {}),
        repo: REDACTED_REPO,
        title: REDACTED_TITLE,
        short: REDACTED_TITLE,
      }
    }),
    edges: chain.edges.map((edge) => ({ ...edge, from: idOut(edge.from), to: idOut(edge.to) })),
    blocking: Object.fromEntries(
      Object.entries(chain.blocking).map(([id, blockers]) => [idOut(id), blockers.map((blocker) => idOut(blocker))]),
    ),
  }
}
