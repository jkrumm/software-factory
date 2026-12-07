/** A poll that is this late is not a poll in flight: the read is stale. */
export const STALE_GRACE_MS = 15_000

/** An update that could not be applied for this long gets a notice with a button. */
export const UPDATE_STUCK_MS = 2 * 60_000

/** One polled read the page holds: when its data arrived and how often it is meant to refresh. */
export interface PolledRead {
  key: readonly unknown[]
  updatedAt: number
  intervalMs: number
  /** A refresh is in flight and has not failed. */
  refreshing: boolean
}

export interface StaleRead {
  label: string
  ageMs: number
  /** a reading the frame also draws (the flow line, the rail's server facts): named after the screen's own */
  frame: boolean
}

/**
 * The interval an observer polls its query at: a number as written, or what a function cadence (a `liveQuery` class) answers
 * for the query now; null when it does not poll.
 */
export function pollInterval(refetchInterval: unknown, query: unknown): number | null {
  const interval =
    typeof refetchInterval === 'function' ? (refetchInterval as (query: unknown) => unknown)(query) : refetchInterval
  return typeof interval === 'number' && interval > 0 ? interval : null
}

/** A first refresh is quiet; a failed read stays visible even while it retries. */
export function refreshingRead(state: {
  fetchStatus: 'fetching' | 'paused' | 'idle'
  status: 'pending' | 'error' | 'success'
  fetchFailureCount: number
}): boolean {
  return state.fetchStatus === 'fetching' && state.status !== 'error' && state.fetchFailureCount === 0
}

const FRAME_ROOTS = new Set(['host', 'pulse'])

const LABELS: Record<string, string> = {
  needs: 'Needs you',
  done: 'Done',
  flow: 'Pulse',
  pulse: 'Flow line',
  'flow-trend': 'Issues over time',
  chain: 'Work',
  kpis: 'KPIs',
  friction: 'Friction',
  finders: 'Finders',
  'capacity-loop': 'Capacity loop',
  throughput: 'Capacity',
  accounts: 'Subscriptions',
  machine: 'Host load',
  machines: 'Machines',
  endeavours: 'Endeavours',
  roadmap: 'Roadmap',
  'open-for-you': 'Open for you',
  host: 'Host history',
  'project-index': 'Projects',
  'project-page': 'Project',
  'project-plan': 'Project plan',
  'project-hygiene': 'Project hygiene',
  issue: 'Issue',
  decision: 'Decision',
  artifact: 'Artifact',
  errands: 'Errands',
}

const labelOf = (key: readonly unknown[]): string => LABELS[String(key[0])] ?? String(key[0])

/** The reads whose data is older than their poll interval and a grace, except a refresh without failures. */
export function staleReads(reads: readonly PolledRead[], now: number): StaleRead[] {
  return reads
    .filter((read) => !read.refreshing && read.updatedAt > 0 && now - read.updatedAt > read.intervalMs + STALE_GRACE_MS)
    .map((read) => ({
      label: labelOf(read.key),
      ageMs: now - read.updatedAt,
      frame: FRAME_ROOTS.has(String(read.key[0])),
    }))
    .sort((a, b) => b.ageMs - a.ageMs)
    .filter((read, at, all) => all.findIndex((other) => other.label === read.label) === at)
}

/** What the shell says of the update: nothing while the bundle is current, `updating` quietly, `stuck` once it has not taken for `UPDATE_STUCK_MS`. */
export type UpdatePhase = 'current' | 'updating' | 'stuck'

export function updatePhase(updatingSince: number | null, now: number): UpdatePhase {
  if (updatingSince === null) return 'current'
  return now - updatingSince >= UPDATE_STUCK_MS ? 'stuck' : 'updating'
}

/** When a build was made, from its id (the base-36 time `vite.config.ts` bakes in); null for an id that is no such time. */
export function buildTime(id: string): number | null {
  const at = Number.parseInt(id, 36)
  return Number.isFinite(at) && at > 1e12 ? at : null
}
