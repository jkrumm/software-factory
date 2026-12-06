import type { IssueId } from '../../kernel/ids.ts'

/**
 * An edge of the chain: `issue` runs only after `after` has closed, in any outcome (a stopped blocker releases what
 * waits for it). An edge is satisfied once, when its blocker is seen closed; a blocker that reopens holds nobody back.
 */
export interface Edge {
  issue: IssueId
  after: IssueId
  satisfied: boolean
  /** who inferred the edge and why (`triage: <reason>`); absent for an edge somebody stated */
  inferredBy?: string | undefined
}

export type EdgeKind = 'after' | 'needs' | 'follows' | 'supersedes'
export type EdgeOp = 'added' | 'removed' | 'relaxed' | 'broken' | 'healed'
export type EdgeSource = `file:${string}` | 'defer' | 'verb' | 'owner' | 'triage' | 'queue' | 'sweep'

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

/** The blockers of an Issue that have not closed yet. */
export const openBlockers = (edges: readonly Edge[], issue: IssueId): IssueId[] =>
  edges.filter((edge) => edge.issue === issue && !edge.satisfied).map((edge) => edge.after)

/**
 * The path that adding `issue -> after` would close into a cycle (`after` waits, through open edges, for `issue`), from
 * `after` to `issue`; undefined when it closes none. An Issue is not after itself.
 */
export function cycleThrough(edges: readonly Edge[], issue: IssueId, after: IssueId): IssueId[] | undefined {
  if (issue === after) return [issue, after]
  const next = new Map<IssueId, IssueId[]>()
  for (const edge of edges) if (!edge.satisfied) next.set(edge.issue, [...(next.get(edge.issue) ?? []), edge.after])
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

/** Edges whose blocker is closed and which are not yet recorded as satisfied. */
export const newlySatisfied = (edges: readonly Edge[], closed: ReadonlySet<IssueId>): Edge[] =>
  edges.filter((edge) => !edge.satisfied && closed.has(edge.after))
