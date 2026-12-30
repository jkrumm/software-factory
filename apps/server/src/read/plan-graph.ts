import type { SQL } from 'bun'
import * as z from 'zod'
import {
  PLAN_GATE_KINDS,
  PLAN_SHIPPED_OUTCOMES,
  type PlanGateKind,
  type PlanGraphEdge,
  type PlanGraphModel,
  type PlanGraphNode,
} from '@software-factory/contract'
import { PlanChunks, type PlanRowFile, rowEdges, rowGates } from '@software-factory/contract/plan-folder'
import { SPEC_APPROVED_SQL } from '../kernel/spec-approval.ts'
import { readChain, type RedactedChain } from './chain.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { readFolderRows } from './plan-rows.ts'
import { readReady, type ReadyOptions } from './ready.ts'
import { readLeadSeats, type SeatTable } from './seats.ts'
import { readTierMinutes } from './tier-minutes.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import { namedChange } from './short-name.ts'

/**
 * One plan folder as the live chain holds it: its rows and the Issues filed into it, the edges with their kind and whether
 * they broke, each waiting node's root class (`readReady`) and the longest remaining chain. A read over stored facts.
 */

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** The longest chain by minutes over the open waits among open nodes, the first to run first. */
export function criticalChain(
  nodes: readonly Pick<PlanGraphNode, 'id' | 'closed' | 'minutes'>[],
  edges: readonly Pick<PlanGraphEdge, 'from' | 'to' | 'kind' | 'satisfied'>[],
): string[] {
  const open = new Map(nodes.filter((node) => !node.closed).map((node) => [node.id, node]))
  const blockers = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.satisfied || (edge.kind !== 'after' && edge.kind !== 'needs')) continue
    if (open.has(edge.from) && open.has(edge.to)) blockers.set(edge.to, [...(blockers.get(edge.to) ?? []), edge.from])
  }
  const known = new Map<string, { minutes: number; chain: string[] }>()
  const longest = (id: string): { minutes: number; chain: string[] } => {
    const seen = known.get(id)
    if (seen) return seen
    // a cycle ends at the node already on the walk
    known.set(id, { minutes: 0, chain: [] })
    const [below] = (blockers.get(id) ?? []).map(longest).sort((a, b) => b.minutes - a.minutes)
    const best = {
      minutes: (below?.minutes ?? 0) + (open.get(id)?.minutes ?? 0),
      chain: [...(below?.chain ?? []), id],
    }
    known.set(id, best)
    return best
  }
  const [best] = [...blockers.keys()]
    .sort()
    .map(longest)
    .sort((a, b) => b.minutes - a.minutes)
  return best?.chain ?? []
}

const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
  title: z.string(),
  name: z.string().nullable(),
  closed_at: z.date().nullable(),
})
const EdgeRow = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  kind: z.enum(['after', 'needs', 'follows', 'supersedes']),
  days: z.number().nullable(),
  satisfied_at: z.date().nullable(),
  held_at: z.date().nullable(),
})
const FiledRow = z.object({ id: z.string(), plan: z.string() })
const GateRow = z.object({ issue_id: z.string(), kind: z.string() })

/** A stored gate of a kind the contract lists; one of any other kind is left out, so it never fails the plan's whole graph. */
const gateOf = (row: z.infer<typeof GateRow>): { issue_id: string; kind: PlanGateKind }[] => {
  const kind = PLAN_GATE_KINDS.find((known) => known === row.kind)
  return kind ? [{ issue_id: row.issue_id, kind }] : []
}

/** The order `planning_edges` is read in: by Issue, what it waits for, the kind. */
const byEdge = (a: z.infer<typeof EdgeRow>, b: z.infer<typeof EdgeRow>): number =>
  a.issue_id.localeCompare(b.issue_id) || a.after_issue.localeCompare(b.after_issue) || a.kind.localeCompare(b.kind)

type Head = Partial<PlanRowFile> & { issue?: number }

const headOf = (head: unknown): Head => (head !== null && typeof head === 'object' ? head : {})

export type PlanGraphOptions = Omit<ReadyOptions, 'plan' | 'repo' | 'product' | 'explain' | 'onRoot'> & {
  /** `<project>/<plan>` */
  id: string
  seatTable?: SeatTable | undefined
}

/** The chunks the plan's plan.md names; none when it names none or the plan has no plan.md. */
function chunksOf(stored: unknown): PlanChunks {
  const parsed = PlanChunks.safeParse(typeof stored === 'string' ? JSON.parse(stored) : stored)
  return parsed.success ? parsed.data : {}
}

/** What the graphs of any number of plans read once: the chain, the stored rows, the root of each wait, the median minutes. */
export interface PlanGraphShared {
  roots: ReadonlyMap<string, NonNullable<PlanGraphNode['root']>>
  served: ReadonlySet<string>
  resolve: (project: string, ref: string) => string | null
  chain: Awaited<ReturnType<typeof readChain>>
  folderRows: Awaited<ReturnType<typeof readFolderRows>>
  openProjects: Awaited<ReturnType<typeof loadOpenProjects>>
  minutesOf: (tier: string | null) => number
  /** the repo of each node of the chain, and of its rows with no Issue alone: the chain's size, so built once */
  repoOfNode: ReadonlyMap<string, string | null>
  repoOfRow: ReadonlyMap<string, string | null>
}

/** The unredacted chain with what it says of the plan folders' rows. */
export type ChainRead = Pick<PlanGraphShared, 'chain' | 'served' | 'resolve'> & { redactedFor: RedactedChain }

export async function readChainRead(
  sql: SQL,
  options: Pick<PlanGraphOptions, 'now' | 'seatTable'> & { queue?: PlanGraphOptions['queue'] },
): Promise<ChainRead> {
  let served: ReadonlySet<string> = new Set()
  let resolve: PlanGraphShared['resolve'] = () => null
  let redactedFor: RedactedChain | undefined
  const chain = await readChain(sql, options.now, {
    seatTable: options.seatTable,
    queue: options.queue ?? undefined,
    onPlans: (plans) => {
      served = plans.folderRows
      resolve = plans.resolve
    },
    onRedactable: (redacted) => {
      redactedFor = redacted
    },
  })
  if (!redactedFor) throw new Error('the chain read gave no redacted form')
  return { chain, served, resolve, redactedFor }
}

export async function readPlanGraphShared(
  sql: SQL,
  options: Omit<PlanGraphOptions, 'id'>,
  /** a chain the caller already read at the same `now`: it is the costliest part, so one reading takes one */
  read?: ChainRead,
): Promise<PlanGraphShared> {
  const { now } = options
  const openProjects = options.redact === true ? await loadOpenProjects(sql) : []
  const roots = new Map<string, NonNullable<PlanGraphNode['root']>>()
  const [{ chain, served, resolve }, folderRows] = await Promise.all([
    // the graph's chain carries no queue reasons: its readers ask them apart
    read ?? readChainRead(sql, { now, seatTable: options.seatTable }),
    readFolderRows(sql),
    readReady(sql, {
      ...options,
      // a caller's chain was read with these queue reasons; one read here carries none, so the ready read takes its own
      redactedChain: read?.redactedFor,
      explain: false,
      onRoot: (node, { class: cls, why, ref, since, gate }) => roots.set(node, { class: cls, why, ref, since, gate }),
    }),
  ])
  const lead = options.seatTable ? await options.seatTable.lead().catch(() => null) : null
  const tierMinutes = await readTierMinutes(sql, now, lead?.tier ?? null)
  const repoOfNode = new Map(chain.nodes.map((node) => [node.id, node.repo] as const))
  const repoOfRow = new Map(chain.nodes.flatMap((node) => (node.kind === 'row' ? [[node.id, node.repo] as const] : [])))
  const minutesOf = (tier: string | null): number => tierMinutes(tier) ?? 1
  return { roots, served, resolve, chain, folderRows, openProjects, minutesOf, repoOfNode, repoOfRow }
}

/** A plan's rows and the Issues filed into it: what its graph is of. */
function membersOf(shared: PlanGraphShared, id: string, filedInto: readonly string[]) {
  const [project = '', name = ''] = id.split('/')
  const { served, resolve, folderRows } = shared
  // which folder rows exist is the chain's one rule
  const stored = (folderRows.get(project) ?? []).filter(
    (row) => row.plan === name && served.has(`${project}:${row.key}`),
  )
  if (stored.length === 0 && filedInto.length === 0) return null
  const rows = stored.map((row) => ({
    key: row.key,
    head: headOf(row.head),
    id: resolve(project, row.key) ?? `row:${project}:${row.key}`,
    done: !row.open,
  }))
  const idOf = (ref: string): string => {
    if (ref.startsWith('#')) return `issue_${ref.slice(1)}`
    return resolve(project, ref) ?? `row:${ref.includes(':') ? ref : `${project}:${ref}`}`
  }
  const members = new Map(rows.map((row) => [row.id, row]))
  const ids = [...members.keys(), ...filedInto.filter((issue) => !members.has(issue))]
  const issueIds = ids.filter((node) => node.startsWith('issue_'))
  return { project, rows, idOf, members, ids, issueIds }
}

/** What the graphs of the plans given read from the store, one query each for all of them together. */
async function readPlanGraphFacts(sql: SQL, shared: PlanGraphShared, plans: readonly string[], table?: SeatTable) {
  const filedRows: unknown[] =
    plans.length === 0
      ? []
      : await sql`SELECT id, plan FROM factory.issues WHERE plan IN ${sql([...plans])} ORDER BY id`
  const filed = Map.groupBy(
    filedRows.map((row) => FiledRow.parse(row)),
    (row) => row.plan,
  )
  const members = new Map(
    plans.flatMap((id) => {
      const found = membersOf(shared, id, filed.get(id)?.map((row) => row.id) ?? [])
      return found ? [[id, found] as const] : []
    }),
  )
  const issueIds = [...new Set([...members.values()].flatMap((one) => one.issueIds))]
  const none = issueIds.length === 0
  const [edgeRows, historyRows, gateRows, seats, approved, chunkRows] = await Promise.all([
    none
      ? []
      : (sql`
          SELECT issue_id, after_issue, kind, days, satisfied_at, held_at FROM factory.planning_edges
          WHERE issue_id IN ${sql(issueIds)} ORDER BY issue_id, after_issue, kind` as Promise<unknown[]>),
    // The planning pass files a row without storing its waits. A pair the store has ever held (added, relaxed, removed)
    // is the store's; any other wait of a filed row is the one its file writes.
    none
      ? []
      : (sql`
          SELECT issue_id, target FROM factory.edge_events
          WHERE issue_id IN ${sql(issueIds)} AND kind IN ('after', 'needs')` as Promise<
          { issue_id: string; target: string }[]
        >),
    none
      ? []
      : (sql`
          SELECT g.issue_id, g.kind FROM factory.planning_gates g
          JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
          WHERE g.passed_at IS NULL AND g.issue_id IN ${sql(issueIds)} ORDER BY g.issue_id, g.kind` as Promise<
          unknown[]
        >),
    readLeadSeats(sql, issueIds, table),
    none
      ? []
      : (sql`
          SELECT i.id FROM factory.issues i WHERE i.id IN ${sql(issueIds)} AND ${sql.unsafe(SPEC_APPROVED_SQL)}` as Promise<
          { id: string }[]
        >),
    members.size === 0
      ? []
      : (sql`SELECT id, chunks FROM factory.plans WHERE id IN ${sql([...members.keys()])}` as Promise<
          { id: string; chunks: unknown }[]
        >),
  ])
  const edges = Map.groupBy(
    edgeRows.map((row) => EdgeRow.parse(row)),
    (row) => row.issue_id,
  )
  const history = Map.groupBy(historyRows, (row) => row.issue_id)
  // the issues the plans name: their members, what their stored edges wait for and what their row files do
  const named = [
    ...new Set([
      ...issueIds,
      ...[...edges.values()].flatMap((rows) => rows.map((edge) => edge.after_issue)),
      ...[...members.values()].flatMap(({ rows, idOf }) =>
        rows.flatMap((row) => rowEdges(row.head).map((edge) => idOf(edge.ref))),
      ),
    ]),
  ].filter((node) => node.startsWith('issue_'))
  const issueRows: unknown[] =
    named.length === 0
      ? []
      : await sql`
          SELECT i.id, i.repo, i.state, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome, COALESCE(f.payload->>'title', i.id) AS title, i.name,
            (SELECT max(x.at) FROM factory.issue_events x
              WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed') AS closed_at
          FROM factory.issues i
          LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
          WHERE i.id IN ${sql(named)}`
  // a row may ask for its seat by role: the role table says what that is today
  const roleSeats = new Map<string, { tier: string; effort: string }>()
  for (const role of new Set(
    [...members.values()].flatMap(({ rows }) =>
      rows.flatMap((row) => (row.head.seat && 'role' in row.head.seat ? [row.head.seat.role] : [])),
    ),
  )) {
    const found = await table
      ?.row?.(role)()
      .catch(() => null)
    if (found) roleSeats.set(role, found)
  }
  return {
    members,
    edges,
    history,
    gates: gateRows.flatMap((row) => gateOf(GateRow.parse(row))),
    seats,
    approved: new Set(approved.map((row) => row.id)),
    chunks: new Map(chunkRows.map((row) => [row.id, row.chunks] as const)),
    issues: new Map(issueRows.map((row) => IssueRow.parse(row)).map((row) => [row.id, row])),
    roleSeats,
  }
}

/** The graphs of the plans given, by id; null: no such plan, or one the caller may not see. */
export async function readPlanGraphs(
  sql: SQL,
  options: Omit<PlanGraphOptions, 'id'> & { shared?: PlanGraphShared },
  plans: readonly string[],
): Promise<Map<string, PlanGraphModel | null>> {
  const shared = options.shared ?? (await readPlanGraphShared(sql, options))
  const redact = options.redact === true
  const shown = plans.filter((id) => !(redact && isWorkRepo(id.split('/')[0] ?? '', shared.openProjects)))
  const facts = await readPlanGraphFacts(sql, shared, shown, options.seatTable)
  return new Map(plans.map((id) => [id, planGraphOf(shared, facts, { ...options, id })] as const))
}

/** Null: no such plan, or one the caller may not see. `shared`: what `readPlanGraphShared` read, for a caller that reads many plans. */
export async function readPlanGraph(
  sql: SQL,
  options: PlanGraphOptions & { shared?: PlanGraphShared },
): Promise<PlanGraphModel | null> {
  return (await readPlanGraphs(sql, options, [options.id])).get(options.id) ?? null
}

function planGraphOf(
  shared: PlanGraphShared,
  facts: Awaited<ReturnType<typeof readPlanGraphFacts>>,
  options: PlanGraphOptions,
): PlanGraphModel | null {
  const { now, id } = options
  const redact = options.redact === true
  const found = facts.members.get(id)
  if (!found) return null
  const { project, rows, idOf, members, ids, issueIds } = found
  const { roots, openProjects, minutesOf, repoOfNode, repoOfRow } = shared
  const hidden = (repo: string): boolean => redact && isWorkRepo(repo, openProjects)
  const { issues, seats, roleSeats, approved: specPassed, gates: openGates } = facts
  const storedEdges = issueIds.flatMap((issue) => facts.edges.get(issue) ?? []).sort(byEdge)
  const storedWaits = new Set([
    ...issueIds.flatMap((issue) => (facts.history.get(issue) ?? []).map((row) => `${row.issue_id}>${row.target}`)),
    ...storedEdges.flatMap((edge) =>
      edge.kind === 'after' || edge.kind === 'needs' ? [`${edge.issue_id}>${edge.after_issue}`] : [],
    ),
  ])

  // a root's ref names a node: one the reader may not see, or that nothing here places, goes unnamed
  const rootShown = (id: string): PlanGraphNode['root'] => {
    const root = roots.get(id) ?? null
    if (!root || !redact) return root
    const end = root.ref.replace(/^cycle:/, '')
    const repo =
      issues.get(end)?.repo ?? repoOfNode.get(end) ?? members.get(end)?.head.repo ?? (members.has(end) ? project : null)
    return repo !== null && !hidden(repo) ? root : { ...root, ref: 'hidden' }
  }

  const nodes = ids.flatMap((node): PlanGraphNode[] => {
    const row = members.get(node)
    const issue = issues.get(node)
    const repo = issue?.repo ?? row?.head.repo ?? project
    if (hidden(repo)) return []
    const written = row?.head.seat
    const asked = written ? ('role' in written ? roleSeats.get(written.role) : written) : undefined
    const seat = seats.get(node) ?? asked
    const closed = issue ? issue.state === 'closed' : row?.done === true
    // a filed Issue's gates are the stored ones; a days wait still running and the checkpoint are no stored gate
    const gates = issue
      ? [
          ...openGates.filter((gate) => gate.issue_id === node).map((gate) => gate.kind),
          ...(storedEdges.some((edge) => edge.issue_id === node && edge.days !== null && edge.satisfied_at === null)
            ? (['date'] as const)
            : []),
          ...(row?.head.checkpoint === 'gate' && !specPassed.has(node) ? (['owner'] as const) : []),
        ]
      : rowGates(row?.head ?? {})
    return [
      {
        id: node,
        key: row?.key ?? null,
        repo,
        ...namedChange(issue?.name ?? row?.head.name, issue?.title ?? row?.head.title ?? row?.key ?? node, repo),
        issue: node.startsWith('issue_') ? Number(node.slice('issue_'.length)) : null,
        state: issue?.state ?? 'row',
        closed,
        outcome: issue?.outcome ?? null,
        closedAt: closed ? (issue?.closed_at?.toISOString() ?? null) : null,
        seat: seat ? { tier: seat.tier, effort: seat.effort } : null,
        root: closed ? null : rootShown(node),
        gates: closed ? [] : [...new Set(gates)],
        minutes: minutesOf(seat?.tier ?? null),
      },
    ]
  })

  const blockerOf = (node: string) => {
    const issue = issues.get(node)
    const closed = issue ? issue.state === 'closed' : members.get(node)?.done === true
    return {
      closed,
      closedAt: issue?.closed_at ?? null,
      unshipped: closed && issue?.outcome != null && !SHIPPED.has(issue.outcome),
    }
  }
  const declared = rows.flatMap((row) =>
    rowEdges(row.head)
      .filter(
        (edge) =>
          edge.kind === 'follows' || edge.kind === 'supersedes' || !storedWaits.has(`${row.id}>${idOf(edge.ref)}`),
      )
      .map((edge): PlanGraphEdge => {
        const from = idOf(edge.ref)
        const blocker = blockerOf(from)
        const blocks = edge.kind === 'after' || edge.kind === 'needs'
        const held = edge.kind === 'needs' && blocker.unshipped
        return {
          from,
          to: row.id,
          kind: edge.kind,
          days: edge.days,
          held,
          satisfied:
            !blocks ||
            (blocker.closed &&
              !held &&
              (edge.days === null ||
                (blocker.closedAt !== null && blocker.closedAt.getTime() + edge.days * 86_400_000 <= now.getTime()))),
        }
      }),
  )
  const kept = storedEdges.map((edge): PlanGraphEdge => {
    const held = edge.satisfied_at === null && edge.held_at !== null
    const blocks = edge.kind === 'after' || edge.kind === 'needs'
    const released = edge.kind === 'after' && edge.days === null && blockerOf(edge.after_issue).closed
    return {
      from: edge.after_issue,
      to: edge.issue_id,
      kind: edge.kind,
      days: edge.days,
      held,
      satisfied: !blocks || edge.satisfied_at !== null || (!held && released),
    }
  })
  const shown = new Set(nodes.map((node) => node.id))
  const hiddenEnd = (node: string): boolean => {
    if (node.startsWith('row:')) {
      const repo = members.get(node)?.head.repo ?? repoOfRow.get(node)
      return hidden(node.split(':')[1] ?? '') || (repo != null && hidden(repo))
    }
    const repo = issues.get(node)?.repo
    return repo !== undefined && hidden(repo)
  }
  const edges = [
    ...new Map([...declared, ...kept].map((edge) => [`${edge.from}>${edge.to}>${edge.kind}`, edge])).values(),
  ].filter((edge) => shown.has(edge.to) && !hiddenEnd(edge.from))

  return {
    at: now.toISOString(),
    plan: id,
    nodes,
    edges,
    critical: criticalChain(nodes, edges),
    chunks: chunksOf(facts.chunks.get(id)),
  }
}
