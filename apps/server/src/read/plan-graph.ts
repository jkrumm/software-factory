import type { SQL } from 'bun'
import * as z from 'zod'
import {
  PLAN_SHIPPED_OUTCOMES,
  type PlanEdgeKind,
  type PlanGateKind,
  type PlanGraphEdge,
  type PlanGraphModel,
  type PlanGraphNode,
} from '@software-factory/contract'
import { isDonePath, type PlanRowFile } from '@software-factory/contract/plan-folder'
import { readChain } from './chain.ts'
import { factsOf } from './kpis-seats.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { readFolderRows } from './plan-rows.ts'
import { readReady, type ReadyOptions } from './ready.ts'
import { readLeadSeats, type SeatTable } from './seats.ts'
import { percentile, windowOf } from './stats.ts'
import { plain } from './words.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

/**
 * One plan folder as the live chain holds it: its rows and the Issues filed into it, the edges with their kind and whether
 * they broke, each waiting node's root class (`readReady`) and the longest remaining chain. A read over stored facts.
 */

/** The days of first leads the working minutes of a tier are read over. */
const WEIGHT_DAYS = 7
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
})
const EdgeRow = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  kind: z.enum(['after', 'needs', 'follows', 'supersedes']),
  days: z.number().nullable(),
  satisfied_at: z.date().nullable(),
  held_at: z.date().nullable(),
})
const GateRow = z.object({ issue_id: z.string(), kind: z.enum(['date', 'release', 'owner', 'pr']) })

type Head = Partial<PlanRowFile> & { issue?: number }

interface Declared {
  ref: string
  kind: PlanEdgeKind
  days: number | null
}

/** The edges a row file writes; `{row, days, closed}` is released by any close, so it is an `after` edge. */
const declaredOf = (head: Head): Declared[] => [
  ...(head.after ?? []).map((ref): Declared => ({ ref, kind: 'after', days: null })),
  ...(head.needs ?? []).map(
    (need): Declared =>
      typeof need === 'string'
        ? { ref: need, kind: 'needs', days: null }
        : { ref: need.row, kind: need.closed ? 'after' : 'needs', days: need.days },
  ),
  ...(head.follows ?? []).map((ref): Declared => ({ ref, kind: 'follows', days: null })),
  ...(head.supersedes ?? []).map((ref): Declared => ({ ref, kind: 'supersedes', days: null })),
]

export type PlanGraphOptions = Omit<ReadyOptions, 'plan' | 'repo' | 'product' | 'explain' | 'onRoot'> & {
  /** `<project>/<plan>` */
  id: string
  seatTable?: SeatTable | undefined
}

/** Null: no such plan, or one the caller may not see. */
export async function readPlanGraph(sql: SQL, options: PlanGraphOptions): Promise<PlanGraphModel | null> {
  const { now, id } = options
  const redact = options.redact === true
  const [project = '', name = ''] = id.split('/')
  const openProjects = redact ? await loadOpenProjects(sql) : []
  const hidden = (repo: string): boolean => redact && isWorkRepo(repo, openProjects)
  if (hidden(project)) return null

  const stored = ((await readFolderRows(sql)).get(project) ?? []).filter(
    (row) => row.plan === name && (row.open || isDonePath(row.path)),
  )
  const filed: { project: string; row_key: string; issue_id: string }[] = await sql`
    SELECT project, row_key, issue_id FROM factory.planning_filed_rows`
  const filedIssue = new Map(filed.map((row) => [`${row.project}:${row.row_key}`, row.issue_id]))
  const filedInto: { id: string }[] = await sql`SELECT id FROM factory.issues WHERE plan = ${id} ORDER BY id`
  if (stored.length === 0 && filedInto.length === 0) return null

  const roots = new Map<string, NonNullable<PlanGraphNode['root']>>()
  const [chain] = await Promise.all([
    readChain(sql, now, { seatTable: options.seatTable }),
    readReady(sql, {
      ...options,
      redact: false,
      explain: false,
      onRoot: (node, root) => roots.set(node, { class: root.class, why: root.why }),
    }),
  ])
  // the chain says which rows are not filed: a key reused from a closed Issue has none of its own
  const unfiled = new Set(chain.nodes.filter((node) => node.kind === 'row').map((node) => node.id))
  const rows = stored.map((row) => {
    const head = (row.head ?? {}) as Head
    const rowNode = `row:${project}:${row.key}`
    const issue =
      head.issue === undefined
        ? unfiled.has(rowNode)
          ? undefined
          : filedIssue.get(`${project}:${row.key}`)
        : `issue_${head.issue}`
    return { key: row.key, head, id: issue ?? rowNode, filed: issue !== undefined, done: !row.open }
  })
  const byKey = new Map(rows.map((row) => [row.key, row.id]))
  const idOf = (ref: string): string => {
    if (ref.startsWith('#')) return `issue_${ref.slice(1)}`
    const [owner, key] = ref.includes(':') ? ref.split(':') : [project, ref]
    const own = owner === project ? byKey.get(key ?? '') : undefined
    return own ?? filedIssue.get(`${owner}:${key}`) ?? `row:${owner}:${key}`
  }

  const members = new Map(rows.map((row) => [row.id, row]))
  const extra = filedInto.map((row) => row.id).filter((issue) => !members.has(issue))
  const ids = [...members.keys(), ...extra]
  const issueIds = ids.filter((node) => node.startsWith('issue_'))
  const edgeRows: unknown[] =
    issueIds.length === 0
      ? []
      : await sql`
          SELECT issue_id, after_issue, kind, days, satisfied_at, held_at FROM factory.planning_edges
          WHERE issue_id IN ${sql(issueIds)} ORDER BY issue_id, after_issue, kind`
  const storedEdges = edgeRows.map((row) => EdgeRow.parse(row))

  const named = [
    ...new Set([
      ...issueIds,
      ...storedEdges.map((edge) => edge.after_issue),
      ...rows.flatMap((row) => declaredOf(row.head).map((edge) => idOf(edge.ref))),
    ]),
  ].filter((node) => node.startsWith('issue_'))
  const issueRows: unknown[] =
    named.length === 0
      ? []
      : await sql`
          SELECT i.id, i.repo, i.state, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome, COALESCE(f.payload->>'title', i.id) AS title
          FROM factory.issues i
          LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
          WHERE i.id IN ${sql(named)}`
  const issues = new Map(issueRows.map((row) => IssueRow.parse(row)).map((row) => [row.id, row]))
  const gateRows: unknown[] =
    issueIds.length === 0
      ? []
      : await sql`
          SELECT g.issue_id, g.kind FROM factory.planning_gates g
          JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
          WHERE g.passed_at IS NULL AND g.issue_id IN ${sql(issueIds)} ORDER BY g.issue_id, g.kind`
  const openGates = gateRows.map((row) => GateRow.parse(row))

  const seats = await readLeadSeats(sql, issueIds, options.seatTable)
  const lead = options.seatTable ? await options.seatTable.lead().catch(() => null) : null
  const facts = await factsOf(sql, windowOf(now, WEIGHT_DAYS), now)
  const medianMinutes = (tier: string | null): number | null => {
    const ms = percentile(
      facts.filter((fact) => tier === null || fact.tier === tier).map((fact) => fact.working_ms),
      0.5,
    )
    return ms === null ? null : Math.round(ms / 60_000)
  }
  const overall = medianMinutes(null)
  const minutesOf = (tier: string | null): number =>
    overall === null ? 1 : (medianMinutes(tier ?? lead?.tier ?? null) ?? overall)

  const nodes = ids.flatMap((node): PlanGraphNode[] => {
    const row = members.get(node)
    const issue = issues.get(node)
    const repo = issue?.repo ?? row?.head.repo ?? project
    if (hidden(repo)) return []
    const asked = row?.head.seat && 'tier' in row.head.seat ? row.head.seat : null
    const started = seats.get(node)
    const seat = started ?? asked
    const closed = issue ? issue.state === 'closed' : row?.done === true
    const rowGates: PlanGateKind[] = [
      ...(row?.head.gates ?? []).map((gate) => Object.keys(gate)[0] as PlanGateKind),
      ...(row?.head.checkpoint === 'gate' ? (['owner'] as const) : []),
    ]
    const gates = issue ? openGates.filter((gate) => gate.issue_id === node).map((gate) => gate.kind) : rowGates
    return [
      {
        id: node,
        key: row?.key ?? null,
        repo,
        title: plain(issue?.title ?? row?.head.title ?? row?.key ?? node, 120),
        issue: node.startsWith('issue_') ? Number(node.slice('issue_'.length)) : null,
        state: issue?.state ?? 'row',
        closed,
        outcome: issue?.outcome ?? null,
        seat: seat ? { tier: seat.tier, effort: seat.effort ?? null } : null,
        root: closed ? null : (roots.get(node) ?? null),
        gates: closed ? [] : [...new Set(gates)],
        minutes: minutesOf(seat?.tier ?? null),
      },
    ]
  })

  const blockerOf = (node: string) => {
    const issue = issues.get(node)
    const closed = issue ? issue.state === 'closed' : members.get(node)?.done === true
    return { closed, unshipped: closed && issue?.outcome != null && !SHIPPED.has(issue.outcome) }
  }
  const declared = rows.flatMap((row) =>
    declaredOf(row.head)
      // a filed Issue's waits are the stored edges; `follows` and `supersedes` of its row are stored only at times
      .filter((edge) => !row.filed || edge.kind === 'follows' || edge.kind === 'supersedes')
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
          satisfied: !blocks || (blocker.closed && !held && edge.days === null),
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
    if (node.startsWith('row:')) return hidden(node.split(':')[1] ?? '')
    const repo = issues.get(node)?.repo
    return repo !== undefined && hidden(repo)
  }
  const edges = [
    ...new Map([...declared, ...kept].map((edge) => [`${edge.from}>${edge.to}>${edge.kind}`, edge])).values(),
  ].filter((edge) => shown.has(edge.to) && !hiddenEnd(edge.from))

  return { at: now.toISOString(), plan: id, nodes, edges, critical: criticalChain(nodes, edges) }
}
