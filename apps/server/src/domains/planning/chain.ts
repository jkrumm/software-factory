import { PLAN_SHIPPED_OUTCOMES } from '@software-factory/contract'
import { type IssueId, issueNumber } from '../../kernel/ids.ts'

/**
 * An edge of the chain: `issue` runs only after `after` has closed. What the close must be depends on the edge's kind:
 * an `after` edge is released by any outcome (a stopped blocker releases what waits for it), a `needs` edge only by a
 * close that shipped (`done`, `healed`, cancelled shipped elsewhere) and is otherwise broken, `follows` and
 * `supersedes` never hold anything back. An edge is satisfied once, when its blocker is seen closed; a blocker that
 * reopens holds nobody back. An edge stored before the kinds existed is an `after` edge.
 */
export interface Edge {
  issue: IssueId
  after: IssueId
  satisfied: boolean
  /** who inferred the edge and why (`triage: <reason>`); absent for an edge somebody stated */
  inferredBy?: string | undefined
  /** absent: `after` */
  kind?: EdgeKind | undefined
  /** the edge holds until this many days after its blocker closed; absent or null: no wait beyond the close */
  days?: number | null | undefined
  /** when the edge broke: its blocker closed without shipping and the edge needs it shipped; null or absent: not broken */
  heldAt?: Date | null | undefined
  /** what the break said, as the queue shows it (`closed dropped: <reason>`); only on a broken edge */
  brokenBy?: string | null | undefined
  /** when a `days` hold on a closed blocker ends; known only once the blocker has closed */
  releaseAt?: Date | null | undefined
  /** the closed blocker of a `days` hold, so the queue's reason can name it; with `releaseAt` only */
  blocker?: { title: string | null; short: string | null; repo: string | null; live: boolean } | undefined
  satisfiedAt?: Date | null | undefined
}

/** How a closed Issue closed: its outcome (`shipped_elsewhere` for a cancel the owner marked so), his reason and the time. */
export interface Closure {
  outcome: string
  reason: string | null
  at: Date
  /** what was filed, where the read carries it */
  title?: string | null | undefined
  /** the short name it was given; none: made from the title */
  name?: string | null | undefined
  repo?: string | null | undefined
}

const DAY_MS = 86_400_000
const REASON_MAX = 300

/** The edge's kind; an edge stored before the kinds is `after`. */
const kindOf = (edge: Pick<Edge, 'kind'>): EdgeKind => edge.kind ?? 'after'

/** Whether an edge can hold its Issue back at all: `follows` and `supersedes` never do. */
export const holds = (edge: Pick<Edge, 'kind'>): boolean => kindOf(edge) === 'after' || kindOf(edge) === 'needs'

/** What a close says of itself, as the queue and the told lead read it: `closed dropped: <reason>`. */
export const closedText = (closure: Pick<Closure, 'outcome' | 'reason'>, reasonMax = REASON_MAX): string => {
  const reason = closure.reason?.replace(/\s+/g, ' ').trim().slice(0, Math.min(reasonMax, REASON_MAX))
  return `closed ${closure.outcome}${reason ? `: ${reason}` : ''}`
}

export type EdgeKind = 'after' | 'needs' | 'follows' | 'supersedes'
export type EdgeOp = 'added' | 'removed' | 'relaxed' | 'broken' | 'healed'
export type EdgeSource = `file:${string}` | 'defer' | 'verb' | 'owner' | 'triage' | 'queue' | 'sweep' | 'signal'

export interface EdgeEvent {
  id: bigint
  issue: IssueId
  /** An Issue id or a project:row key. */
  target: string
  kind: EdgeKind
  days: number | null
  op: EdgeOp
  source: EdgeSource
  actor: string
  reason: string | null
  at: Date
  inferredBy: string | null
  heldAt: Date | null
  satisfiedAt: Date | null
}

/**
 * An edge a plan row's file wrote whose target has no Issue yet: a row not filed (`project:key`) or an Issue number that
 * names none (`issue:#<n>`). It lives in the edge events alone; one of a holding kind keeps its Issue out of the queue
 * until the target has an Issue, when it becomes a stored edge (fail closed: a target nobody files holds for good).
 */
export interface PendingEdge {
  issue: IssueId
  target: string
  kind: EdgeKind
  days: number | null
  source: EdgeSource
  reason: string | null
}

/** The target of a pending edge for an Issue number that names no Issue. */
export const missingIssueTarget = (n: number): string => `issue:#${n}`

/** Edge facts, not the admission sampler's `ready_since` measurement. */
export type FoldedEdge = Pick<
  EdgeEvent,
  'issue' | 'target' | 'kind' | 'days' | 'inferredBy' | 'heldAt' | 'satisfiedAt'
> & {
  createdAt: Date
}

/** Replay in append order: event times can tie, and historical removals precede the migration snapshot. */
export function foldEdges(events: readonly EdgeEvent[]): FoldedEdge[] {
  const edges = new Map<string, FoldedEdge>()
  for (const event of events.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const { issue, target, kind, days, at, inferredBy, heldAt, satisfiedAt } = event
    const key = JSON.stringify([issue, target, kind])
    switch (event.op) {
      case 'added':
        edges.set(key, { issue, target, kind, days, createdAt: at, inferredBy, heldAt, satisfiedAt })
        break
      case 'removed':
        edges.delete(key)
        break
      case 'relaxed': {
        // The event names the old kind. Relaxing a needs edge leaves an independently added after edge alone.
        const edge = edges.get(key)
        if (!edge || kind !== 'needs') break
        edges.delete(key)
        const after = JSON.stringify([issue, target, 'after'])
        if (!edges.has(after)) edges.set(after, { ...edge, kind: 'after', days, heldAt, satisfiedAt })
        break
      }
      case 'broken':
      case 'healed': {
        const edge = edges.get(key)
        if (edge) edges.set(key, { ...edge, heldAt, satisfiedAt })
        break
      }
    }
  }
  return [...edges.values()]
}

/** The Issue that stands for `issue` now: the end of its `supersedes` chain (the newest replacement); itself when none. */
export function replacementOf(edges: readonly Edge[], issue: IssueId): IssueId {
  const seen = new Set<IssueId>()
  let at = issue
  while (!seen.has(at)) {
    seen.add(at)
    const by = edges.filter((edge) => edge.kind === 'supersedes' && edge.after === at && !seen.has(edge.issue))
    at = by.map((edge) => edge.issue).toSorted((a, b) => issueNumber(b) - issueNumber(a))[0] ?? at
  }
  return at
}

/** The blockers of an Issue that have not closed yet. */
export const openBlockers = (edges: readonly Edge[], issue: IssueId): IssueId[] =>
  edges.filter((edge) => edge.issue === issue && !edge.satisfied && holds(edge)).map((edge) => edge.after)

/**
 * The path that adding `issue -> after` would close into a cycle (`after` waits, through open edges, for `issue`), from
 * `after` to `issue`; undefined when it closes none. An Issue is not after itself.
 */
export function cycleThrough(edges: readonly Edge[], issue: IssueId, after: IssueId): IssueId[] | undefined {
  if (issue === after) return [issue, after]
  const next = new Map<IssueId, IssueId[]>()
  for (const edge of edges)
    if (!edge.satisfied && holds(edge)) next.set(edge.issue, [...(next.get(edge.issue) ?? []), edge.after])
  const walk = (at: IssueId, path: IssueId[], seen: Set<IssueId>): IssueId[] | undefined => {
    if (at === issue) return [...path, at]
    if (seen.has(at)) return undefined
    seen.add(at)
    for (const on of next.get(at) ?? []) {
      const found = walk(on, [...path, at], seen)
      if (found) return found
    }
    return undefined
  }
  return walk(after, [], new Set())
}

/** Edges whose blocker is closed and which are not yet recorded as satisfied, whatever the outcome (an `after` edge's rule). */
export const newlySatisfied = (edges: readonly Edge[], closed: ReadonlySet<IssueId>): Edge[] =>
  edges.filter((edge) => !edge.satisfied && closed.has(edge.after))

export interface BrokenEdge {
  edge: Edge
  /** the break as the queue shows it: `closed dropped: <reason>` */
  reason: string
}

export interface EdgeVerdict {
  /** edges to record as satisfied now */
  release: Edge[]
  /** `needs` edges whose blocker closed without shipping and which are not yet held */
  broken: BrokenEdge[]
}

/**
 * What the closes seen so far do to the open edges. An `after` edge is released by any close. A `needs` edge is released
 * by a close that shipped and otherwise breaks (once: an edge already held stays held and is released only by a later
 * close that shipped). A `days` edge is released once that many days have passed since its blocker closed. `follows` and
 * `supersedes` are left alone.
 */
export function judgeEdges(edges: readonly Edge[], closures: ReadonlyMap<IssueId, Closure>, now: Date): EdgeVerdict {
  const verdict: EdgeVerdict = { release: [], broken: [] }
  for (const edge of edges) {
    const closure = closures.get(edge.after)
    if (edge.satisfied || !holds(edge) || !closure) continue
    if (kindOf(edge) === 'needs' && !PLAN_SHIPPED_OUTCOMES.includes(closure.outcome)) {
      if (!edge.heldAt) verdict.broken.push({ edge, reason: closedText(closure) })
      continue
    }
    if (edge.days && now.getTime() < closure.at.getTime() + edge.days * DAY_MS) continue
    verdict.release.push(edge)
  }
  return verdict
}

/** When a `days` hold on a closed blocker ends; null for an edge with no days. */
export const releaseAtOf = (edge: Pick<Edge, 'days'>, closure: Pick<Closure, 'at'>): Date | null =>
  edge.days ? new Date(closure.at.getTime() + edge.days * DAY_MS) : null
