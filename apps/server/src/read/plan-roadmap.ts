import {
  notBeforeMs,
  PLAN_ROADMAP_DAYS,
  PLAN_SHIPPED_OUTCOMES,
  type PlanGateKind,
  type PlanGraphModel,
  type PlanGraphNode,
  type PlanRoadmapEntry,
  type PlanRoadmapMark,
  type PlanRoadmapModel,
  type PlanRoadmapState,
  pulseStateOf,
} from '@software-factory/contract'
import { Gate } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { PlanStatus } from '../kernel/plan-status.ts'
import {
  type HorizonOptions,
  pathDaysOf,
  type PathNode,
  productOfPlan,
  readPlans,
  readSlate,
  type SlateOf,
} from './horizon.ts'
import { readPlanGraph, readPlanGraphShared } from './plan-graph.ts'

/**
 * The roadmap by plan (`read plan-roadmap`): each plan with an open row, read off the live chain (`readPlanGraph`): its rows
 * by where they stand, its chunks, the rows it closed per day, the days of its critical path and the gates and dates ahead.
 * `planRoadmapOf` is pure over facts; `readPlanRoadmap` reads them. A work repo is on none of it.
 */

const DAY_MS = 86_400_000
/** a seat's median working minutes over this are one day of the plan's critical path, as the horizon counts them */
const DAY_MINUTES = 1440
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** One gate that holds a row, with what it names and when it ends. */
export interface GateFact {
  kind: PlanGateKind
  /** the owner's question, the release, the pull request or the date as written */
  ref: string | null
  /** a date gate's date; an owner gate's default date */
  at: Date | null
  /** an owner gate's default answer */
  default: string | null
}

export interface PlanRoadmapFacts {
  /** `<project>/<plan>` */
  plan: string
  product: string
  title: string
  status: Exclude<PlanStatus, 'closed'>
  graph: PlanGraphModel
  /** when each closed Issue closed, the plan's and those its rows wait for */
  closedAt: ReadonlyMap<string, Date>
  /** the open gates of each node */
  gates: ReadonlyMap<string, readonly GateFact[]>
}

type Standing = 'done' | 'inWork' | 'ready' | 'waiting' | 'held' | 'stopped'

/** Where a node stands; `stopped` is a row whose Issue closed without shipping: it holds nothing and is not counted. */
function standingOf(node: PlanGraphNode): Standing {
  if (node.closed) return node.outcome === null || SHIPPED.has(node.outcome) ? 'done' : 'stopped'
  if (node.root?.class === 'held' || node.root?.class === 'stranded') return 'held'
  if (node.issue !== null && pulseStateOf({ state: node.state, queueKind: null }) === 'running') return 'inWork'
  if (node.root === null) return node.state === 'waiting' ? 'waiting' : 'ready'
  return 'waiting'
}

/** The chunk a key falls in: the second segment of the key, which a plan.md may name. */
const segmentOf = (key: string): string => {
  const parts = key.split('-')
  return parts[1] ?? parts[0] ?? key
}

const dayOf = (at: Date): string => at.toISOString().slice(0, 10)
const round = (value: number): number => Math.round(value * 10) / 10

const byDate = (a: PlanRoadmapMark, b: PlanRoadmapMark): number =>
  (a.at === null ? Infinity : Date.parse(a.at)) - (b.at === null ? Infinity : Date.parse(b.at)) ||
  (a.row ?? '').localeCompare(b.row ?? '', 'en')

/** The days of closes, today last. */
function closesOf(now: Date, closed: readonly Date[]): PlanRoadmapEntry['closed'] {
  const days = Array.from({ length: PLAN_ROADMAP_DAYS }, (_, back) =>
    dayOf(new Date(now.getTime() - (PLAN_ROADMAP_DAYS - 1 - back) * DAY_MS)),
  )
  return days.map((day) => ({ day, rows: closed.filter((at) => dayOf(at) === day).length }))
}

function inspect(facts: PlanRoadmapFacts, now: Date) {
  const { graph, closedAt, gates } = facts
  const legacy = facts.plan.endsWith('/plan.yaml')
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const counted = graph.nodes
    .filter((node) => legacy || node.key !== null)
    .map((node) => ({ node, standing: standingOf(node) }))
    .filter((one) => one.standing !== 'stopped')
  const open = counted.filter((one) => one.standing !== 'done')
  if (open.length === 0) return null

  // the waits that still hold, by the node that waits
  const waits = new Map<string, PlanGraphModel['edges']>()
  for (const edge of graph.edges) {
    if (edge.satisfied || (edge.kind !== 'after' && edge.kind !== 'needs')) continue
    waits.set(edge.to, [...(waits.get(edge.to) ?? []), edge])
  }

  const seenOnYou = new Set<string>()
  const onYou = (id: string): boolean => {
    const node = byId.get(id)
    if (!node || node.closed || seenOnYou.has(id)) return false
    seenOnYou.add(id)
    const ahead = waits.get(id) ?? []
    // an owner gate asks him only where nothing stands ahead of it: behind a date or a row of work it waits its turn,
    // and the owner's list (`read needs`) has nothing for him yet
    if (node.gates.includes('owner') && ahead.length === 0) return true
    return ahead.some((edge) => onYou(edge.from))
  }
  // a dated read waits on a date alone: its own, or a days wait after a closed blocker, or only on dated reads
  const datedMemo = new Map<string, boolean>()
  const dated = (id: string): boolean => {
    const known = datedMemo.get(id)
    if (known !== undefined) return known
    datedMemo.set(id, false)
    const node = byId.get(id)
    if (!node || node.closed || standingOf(node) === 'inWork' || !node.gates.every((gate) => gate === 'date'))
      return false
    const ups = waits.get(id) ?? []
    const only = ups.every((edge) => {
      const blocker = byId.get(edge.from)
      if (!blocker) return false
      return blocker.closed ? edge.days !== null && !edge.held : dated(edge.from)
    })
    const result = (node.gates.includes('date') || ups.length > 0) && only
    datedMemo.set(id, result)
    return result
  }

  const marks: PlanRoadmapMark[] = open.flatMap(({ node }) => {
    const facts = gates.get(node.id) ?? []
    const own = facts.map((gate): PlanRoadmapMark => ({
      kind: gate.kind,
      row: node.key,
      title: node.title,
      at: gate.at?.toISOString() ?? null,
      days: null,
      ref: gate.ref,
      default: gate.default,
    }))
    const checkpoint =
      node.gates.includes('owner') && !facts.some((gate) => gate.kind === 'owner')
        ? [{ kind: 'owner' as const, row: node.key, title: node.title, at: null, days: null, ref: null, default: null }]
        : []
    const waited = (waits.get(node.id) ?? []).flatMap((edge): PlanRoadmapMark[] => {
      if (edge.days === null) return []
      const closed = closedAt.get(edge.from)
      const base = { kind: 'date' as const, row: node.key, title: node.title, ref: null, default: null }
      if (closed) return [{ ...base, at: new Date(closed.getTime() + edge.days * DAY_MS).toISOString(), days: null }]
      return [{ ...base, at: null, days: edge.days }]
    })
    return [...own, ...checkpoint, ...waited]
  })
  marks.sort(byDate)

  const classes = { done: 0, inWork: 0, ready: 0, waiting: 0, held: 0 }
  for (const { standing } of counted) if (standing !== 'stopped') classes[standing]++
  const waitingRows = classes.ready + classes.waiting

  // the chunks: a plan.md name for a group of segments, else the segment itself
  const chunkOf = (key: string): string => {
    const segment = segmentOf(key)
    return Object.entries(graph.chunks).find(([, segments]) => segments.includes(segment))?.[0] ?? segment
  }
  const chunks = new Map<string, { name: string; done: number; total: number }>()
  for (const { node, standing } of [...counted].sort((a, b) =>
    (a.node.key ?? '').localeCompare(b.node.key ?? '', 'en'),
  )) {
    if (node.key === null) continue
    const name = chunkOf(node.key)
    const chunk = chunks.get(name) ?? { name, done: 0, total: 0 }
    chunk.total++
    if (standing === 'done') chunk.done++
    chunks.set(name, chunk)
  }

  const closed = counted.flatMap(({ node, standing }) => {
    const at = standing === 'done' ? closedAt.get(node.id) : undefined
    return at ? [at] : []
  })

  let state: PlanRoadmapState
  if (facts.status !== 'active') state = 'paused'
  else if (classes.inWork > 0) state = 'building'
  else if (classes.ready > 0 || open.some(({ node }) => node.root?.class === 'work')) state = 'next'
  else if (open.some(({ node }) => onYou(node.id))) state = 'waits_on_you'
  else if (open.some(({ node }) => dated(node.id))) state = 'waiting_for_date'
  else state = 'runs_dry'

  // the remaining critical path: every open node at its seat's median, after its blockers, not before its dates
  const pathNodes = new Map<string, PathNode>(
    graph.nodes
      .filter((node) => !node.closed)
      .map((node) => {
        const ups = waits.get(node.id) ?? []
        const notBefore = [
          ...(gates.get(node.id) ?? []).flatMap((gate) => (gate.at ? [gate.at.getTime()] : [])),
          ...ups.flatMap((edge) => {
            const at = closedAt.get(edge.from)
            return edge.days !== null && at ? [at.getTime() + edge.days * DAY_MS] : []
          }),
        ].map((at) => (at - now.getTime()) / DAY_MS)
        const lags = ups.flatMap((edge) =>
          edge.days !== null && !closedAt.has(edge.from) ? [[edge.from, edge.days] as const] : [],
        )
        return [
          node.id,
          {
            days: node.minutes / DAY_MINUTES,
            notBefore: Math.max(0, ...notBefore),
            blockers: ups.map((edge) => edge.from),
            lags: new Map(lags),
          },
        ]
      }),
  )
  // what holds it while nothing of it is being built: rows in their Watch, dated reads, or a row of another plan
  const watching = open.filter(({ node }) => node.state === 'watching').length
  const building = classes.inWork - watching
  const allDated = open.every(({ node }) => dated(node.id))
  const behindAnother = open.some(({ node }) => (waits.get(node.id) ?? []).some((edge) => !byId.has(edge.from)))
  let pending: PlanRoadmapEntry['pending'] = null
  if (state !== 'paused' && state !== 'waits_on_you' && state !== 'next' && building === 0 && classes.ready === 0) {
    if (watching > 0) pending = 'watch'
    else if (allDated) pending = 'date'
    else if (behindAnother) pending = 'programme'
  }
  const finish = pathDaysOf(pathNodes)
  const unknown =
    facts.status !== 'active' || classes.held > 0 || marks.some((mark) => mark.kind === 'owner' && mark.at === null)
  const estimateDays = unknown ? null : round(Math.max(...open.map(({ node }) => finish(node.id))))

  const entry: PlanRoadmapEntry = {
    plan: facts.plan,
    product: facts.product,
    title: facts.title,
    shelved: facts.status === 'shelved',
    state,
    rows: {
      done: classes.done,
      inWork: classes.inWork,
      waiting: waitingRows,
      held: classes.held,
      total: classes.done + classes.inWork + waitingRows + classes.held,
    },
    chunks: [...chunks.values()],
    closed: closesOf(now, closed),
    estimateDays,
    pending,
    marks,
  }
  const next = marks.flatMap((mark) => (mark.kind === 'date' && mark.at ? [Date.parse(mark.at)] : []))
  return {
    entry,
    allDated,
    next: next.length === 0 ? null : Math.min(...next),
  }
}

/** The roadmap of the plans given, in their order: entries for those with an open row, the date-only ones folded. */
export function planRoadmapOf(input: { now: Date; plans: readonly PlanRoadmapFacts[] }): PlanRoadmapModel {
  const entries: PlanRoadmapEntry[] = []
  const folded: { plans: string[]; items: PlanRoadmapModel['folded']['items']; next: number | null } = {
    plans: [],
    items: [],
    next: null,
  }
  for (const facts of input.plans) {
    const seen = inspect(facts, input.now)
    if (!seen) continue
    if (seen.allDated && facts.status === 'active') {
      folded.plans.push(facts.plan)
      folded.items.push({
        plan: facts.plan,
        title: seen.entry.title,
        rows: { done: seen.entry.rows.done, total: seen.entry.rows.total },
        next: seen.next === null ? null : new Date(seen.next).toISOString(),
      })
      if (seen.next !== null) folded.next = Math.min(folded.next ?? Infinity, seen.next)
      continue
    }
    entries.push(seen.entry)
  }
  return {
    at: input.now.toISOString(),
    entries,
    folded: {
      count: folded.plans.length,
      items: folded.items,
      next: folded.next === null ? null : new Date(folded.next).toISOString(),
      plans: folded.plans,
    },
  }
}

const TitleRow = z.object({ id: z.string(), title: z.string().nullable() })
const GateRow = z.object({
  issue_id: z.string(),
  kind: z.enum(['date', 'release', 'owner', 'pr']),
  ref: z.string(),
  default_answer: z.string().nullable(),
  due: z.date().nullable(),
})
const CloseRow = z.object({ issue_id: z.string(), at: z.date() })

const dateOf = (value: string): Date | null => {
  const at = notBeforeMs(value)
  return Number.isNaN(at) ? null : new Date(at)
}

/** What a stored row file writes about its gates, as a gate fact. */
function writtenGates(head: unknown): GateFact[] {
  const gates = z.array(Gate).safeParse((head as { gates?: unknown } | null)?.gates ?? [])
  if (!gates.success) return []
  return gates.data.map((gate): GateFact => {
    if ('date' in gate) return { kind: 'date', ref: gate.date, at: dateOf(gate.date), default: null }
    if ('release' in gate) return { kind: 'release', ref: gate.release, at: null, default: null }
    if ('pr' in gate) return { kind: 'pr', ref: gate.pr, at: null, default: null }
    return { kind: 'owner', ref: gate.owner, at: gate.by ? dateOf(gate.by) : null, default: gate.default ?? null }
  })
}

/**
 * The roadmap over the database: the plans of the slate that are not closed and hold an open row or Issue, each read off the
 * live chain. Plans are named by `plan.md` title, a legacy `plan.yaml` by its product. Read-only SQL.
 */
export async function readPlanRoadmap(
  sql: SQL,
  options: HorizonOptions & { slate: SlateOf },
): Promise<PlanRoadmapModel> {
  const { now } = options
  const found = await readPlans(sql, options)
  const slate = (await readSlate(sql, found, options.slate)).flatMap((entry) =>
    entry.status === 'closed' ? [] : [{ ...entry, status: entry.status }],
  )
  const graphOptions = {
    now,
    queue: options.queue,
    productsFile: options.productsFile,
    seatTable: options.seatTable,
    groups: { order: [], of: () => 'Other' },
    redact: true,
  }
  const shared = await readPlanGraphShared(sql, graphOptions)
  const openIssuePlans = new Set(found.counted.map((issue) => issue.plan))
  const holdsOpen = (plan: string): boolean => {
    const [project = '', name = ''] = plan.split('/')
    return (
      openIssuePlans.has(plan) || (shared.folderRows.get(project) ?? []).some((row) => row.plan === name && row.open)
    )
  }
  const graphs: { plan: (typeof slate)[number]; graph: PlanGraphModel }[] = []
  for (const plan of slate.filter((entry) => holdsOpen(entry.plan))) {
    const graph = await readPlanGraph(sql, { ...graphOptions, id: plan.plan, shared })
    if (graph) graphs.push({ plan, graph })
  }

  const issueIds = [
    ...new Set(
      graphs.flatMap(({ graph }) => [...graph.nodes.map((node) => node.id), ...graph.edges.map((edge) => edge.from)]),
    ),
  ].filter((id) => id.startsWith('issue_'))
  const [titles, gateRows, closeRows] = await Promise.all([
    sql`SELECT id, title FROM factory.plans` as Promise<unknown[]>,
    issueIds.length === 0
      ? []
      : (sql`
          SELECT issue_id, kind, ref, default_answer, due FROM factory.planning_gates
          WHERE passed_at IS NULL AND issue_id IN ${sql(issueIds)}` as Promise<unknown[]>),
    issueIds.length === 0
      ? []
      : (sql`
          SELECT e.issue_id, max(e.at) AS at FROM factory.issue_events e
          JOIN factory.issues i ON i.id = e.issue_id AND i.state = 'closed'
          WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.issue_id IN ${sql(issueIds)}
          GROUP BY e.issue_id` as Promise<unknown[]>),
  ])
  const titleOf = new Map(titles.map((raw) => TitleRow.parse(raw)).map((row) => [row.id, row.title] as const))
  const closedAt = new Map(closeRows.map((raw) => CloseRow.parse(raw)).map((row) => [row.issue_id, row.at] as const))
  const stored = new Map<string, GateFact[]>()
  for (const row of gateRows.map((raw) => GateRow.parse(raw))) {
    const gate: GateFact =
      row.kind === 'date'
        ? { kind: 'date', ref: row.ref, at: row.due ?? dateOf(row.ref), default: null }
        : row.kind === 'owner'
          ? { kind: 'owner', ref: row.ref, at: row.due, default: row.default_answer }
          : { kind: row.kind, ref: row.ref, at: null, default: null }
    stored.set(row.issue_id, [...(stored.get(row.issue_id) ?? []), gate])
  }

  return planRoadmapOf({
    now,
    plans: graphs.map(({ plan, graph }) => {
      const [project = '', name = ''] = plan.plan.split('/')
      const heads = new Map((shared.folderRows.get(project) ?? []).map((row) => [row.key, row.head] as const))
      const gates = new Map<string, readonly GateFact[]>()
      for (const node of graph.nodes) {
        if (node.closed) continue
        const own =
          node.id.startsWith('row:') && node.key !== null
            ? writtenGates(heads.get(node.key))
            : (stored.get(node.id) ?? [])
        if (own.length > 0) gates.set(node.id, own)
      }
      const product = productOfPlan(found.read.products, plan.plan)
      return {
        plan: plan.plan,
        product,
        title: name === 'plan.yaml' ? product : (titleOf.get(plan.plan) ?? name),
        status: plan.status,
        graph,
        closedAt,
        gates,
      }
    }),
  })
}
