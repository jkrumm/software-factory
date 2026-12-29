import type { SQL } from 'bun'
import * as z from 'zod'
import {
  PLAN_SHIPPED_OUTCOMES,
  type PlanGraphEdge,
  type PlanGraphModel,
  type PlanGraphNode,
} from '@software-factory/contract'
import { PlanChunks, type PlanRowFile, rowEdges, rowGates } from '@software-factory/contract/plan-folder'
import { SPEC_APPROVED_SQL } from '../kernel/spec-approval.ts'
import { readChain } from './chain.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { readFolderRows } from './plan-rows.ts'
import { readReady, type ReadyOptions } from './ready.ts'
import { readLeadSeats, type SeatTable } from './seats.ts'
import { readTierMinutes } from './tier-minutes.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import { changeTitle } from './plain.ts'
import { shortOf } from './short-name.ts'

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
const GateRow = z.object({ issue_id: z.string(), kind: z.enum(['date', 'release', 'owner', 'pr']) })

type Head = Partial<PlanRowFile> & { issue?: number }

const headOf = (head: unknown): Head => (head !== null && typeof head === 'object' ? head : {})

export type PlanGraphOptions = Omit<ReadyOptions, 'plan' | 'repo' | 'product' | 'explain' | 'onRoot'> & {
  /** `<project>/<plan>` */
  id: string
  seatTable?: SeatTable | undefined
}

/** The chunks the plan's plan.md names; none when it names none or the plan has no plan.md. */
async function chunksOf(sql: SQL, id: string): Promise<PlanChunks> {
  const found: { chunks: unknown }[] = await sql`SELECT chunks FROM factory.plans WHERE id = ${id}`
  const stored = found[0]?.chunks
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

export async function readPlanGraphShared(sql: SQL, options: Omit<PlanGraphOptions, 'id'>): Promise<PlanGraphShared> {
  const { now } = options
  const openProjects = options.redact === true ? await loadOpenProjects(sql) : []
  const roots = new Map<string, NonNullable<PlanGraphNode['root']>>()
  let served: ReadonlySet<string> = new Set()
  let resolve: PlanGraphShared['resolve'] = () => null
  const [chain, folderRows] = await Promise.all([
    readChain(sql, now, {
      seatTable: options.seatTable,
      onPlans: (plans) => {
        served = plans.folderRows
        resolve = plans.resolve
      },
    }),
    readFolderRows(sql),
    readReady(sql, {
      ...options,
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

/** Null: no such plan, or one the caller may not see. `shared`: what `readPlanGraphShared` read, for a caller that reads many plans. */
export async function readPlanGraph(
  sql: SQL,
  options: PlanGraphOptions & { shared?: PlanGraphShared },
): Promise<PlanGraphModel | null> {
  const { now, id } = options
  const redact = options.redact === true
  const [project = '', name = ''] = id.split('/')
  const { roots, served, resolve, folderRows, openProjects, minutesOf, repoOfNode, repoOfRow } =
    options.shared ?? (await readPlanGraphShared(sql, options))
  const hidden = (repo: string): boolean => redact && isWorkRepo(repo, openProjects)
  if (hidden(project)) return null

  // which folder rows exist is the chain's one rule
  const stored = (folderRows.get(project) ?? []).filter(
    (row) => row.plan === name && served.has(`${project}:${row.key}`),
  )
  const filedInto: { id: string }[] = await sql`SELECT id FROM factory.issues WHERE plan = ${id} ORDER BY id`
  if (stored.length === 0 && filedInto.length === 0) return null

  const rows = stored.map((row) => {
    const node = resolve(project, row.key) ?? `row:${project}:${row.key}`
    return {
      key: row.key,
      head: headOf(row.head),
      id: node,
      done: !row.open,
    }
  })
  const idOf = (ref: string): string => {
    if (ref.startsWith('#')) return `issue_${ref.slice(1)}`
    return resolve(project, ref) ?? `row:${ref.includes(':') ? ref : `${project}:${ref}`}`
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
  // The planning pass files a row without storing its waits. A pair the store has ever held (added, relaxed, removed)
  // is the store's; any other wait of a filed row is the one its file writes.
  const history: { issue_id: string; target: string }[] =
    issueIds.length === 0
      ? []
      : await sql`
          SELECT issue_id, target FROM factory.edge_events
          WHERE issue_id IN ${sql(issueIds)} AND kind IN ('after', 'needs')`
  const storedWaits = new Set([
    ...history.map((row) => `${row.issue_id}>${row.target}`),
    ...storedEdges.flatMap((edge) =>
      edge.kind === 'after' || edge.kind === 'needs' ? [`${edge.issue_id}>${edge.after_issue}`] : [],
    ),
  ])

  const named = [
    ...new Set([
      ...issueIds,
      ...storedEdges.map((edge) => edge.after_issue),
      ...rows.flatMap((row) => rowEdges(row.head).map((edge) => idOf(edge.ref))),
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
  // a row may ask for its seat by role: the role table says what that is today
  const roleSeats = new Map<string, { tier: string; effort: string }>()
  for (const role of new Set(
    rows.flatMap((row) => (row.head.seat && 'role' in row.head.seat ? [row.head.seat.role] : [])),
  )) {
    const found = await options.seatTable
      ?.row?.(role)()
      .catch(() => null)
    if (found) roleSeats.set(role, found)
  }
  const approved: { id: string }[] =
    issueIds.length === 0
      ? []
      : await sql`
          SELECT i.id FROM factory.issues i WHERE i.id IN ${sql(issueIds)} AND ${sql.unsafe(SPEC_APPROVED_SQL)}`
  const specPassed = new Set(approved.map((row) => row.id))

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
        title: changeTitle(issue?.title ?? row?.head.title ?? row?.key ?? node),
        short: shortOf(issue?.name ?? row?.head.name, issue?.title ?? row?.head.title ?? row?.key ?? node, repo),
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
    chunks: await chunksOf(sql, id),
  }
}
