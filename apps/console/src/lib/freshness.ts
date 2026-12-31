import { STATE_LABELS } from '@software-factory/contract' /** A poll that is this late is not a poll in flight: the read is stale. */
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

const LABELS: Record<string, string> = {
  now: 'Overview',
  'flow-map': 'Flow',
  'flow-list': 'Flow',
  'flow-shipped': 'Flow',
  'standing-agent': 'Standing agent',
  limits: 'What limited it',
  limit: 'The limit',
  bottleneck: 'Bottleneck',
  changes: 'Changes',
  needs: 'Yours',
  yours: 'Yours',
  'look-at': 'Look at',
  settled: 'Settled without you',
  shipped: 'Shipped',
  ended: 'Ended agents',
  way: 'Delivery',
  'thread-results': 'Results',
  'talk-marks': 'Your marks',
  'at-work': STATE_LABELS.atWork,
  // the open cards Needs you titles its items with; the palette's full list shares the root and never polls
  'issue-cards': 'Yours',
  done: 'Done',
  flow: 'Pulse',
  faults: 'What is broken',
  pulse: 'Pulse',
  'flow-trend': 'Issues over time',
  chain: 'Work',
  kpis: 'KPIs',
  friction: 'Friction',
  agents: 'Agents',
  'capacity-loop': 'Capacity loop',
  throughput: 'Capacity',
  accounts: 'Subscriptions',
  'week-spend': 'Where the week went',
  'impact-shipped': 'Changes',
  insights: 'Worth an act',
  'decision-results': 'Your decisions',
  'fix-follow': 'Done twice',
  'ship-went': 'Where the work went',
  'impact-finders': 'Helpers',
  machine: 'Host load',
  machines: 'Machines',
  places: 'Machine loads',
  'machine-use': 'Machine use',
  'ci-products': 'CI',
  host: 'Host history',
  'macbook-mode': 'MacBook mode',
  'plan-roadmap': 'Roadmap',
  'plan-graph': 'Plan steps',
  'plan-words': 'Plan decisions',
  'ship-picture': 'Result picture',
  left: 'What it left',
  'project-index': 'Projects',
  'project-page': 'Project',
  'products-live': 'What its users have',
  product: 'This product',
  products: 'Products',
  'project-plan': 'Project plan',
  'project-hygiene': 'Project hygiene',
  marks: 'Marks',
  issue: 'Issue',
  decision: 'Decision',
  artifact: 'Artifact',
  errands: 'Errands',
  runway: 'Runway',
  queue: 'What is in line',
  team: 'Team',
  since: 'Since your last visit',
  'artifact-view': 'Artifact',
  'artifact-list': 'Artifacts',
  library: 'Documents',
  'artifact-search': 'Search',
  'thread-search': 'Search',
  'artifact-collections': 'Collections',
  'artifact-plans': 'Artifact plans',
  'project-setup': 'Project setup',
  story: 'Agent',
  screen: 'Terminal',
  tree: 'Its changes',
  spans: 'Waits',
  chat: 'Chat',
  thread: 'Chat',
  threads: 'Chats',
  find: 'Search',
  'thread-tiers': 'Models',
  'thread-notes': 'Chat notes',
  'thread-note-versions': 'Note versions',
  'thread-told': 'What an agent was told',
}

// the kept-marks read has no repo in its key: Yours polls it beside the needs read, and both say that read's name; a
// project's marks tab is Marks
const labelOf = (key: readonly unknown[]): string => {
  if (key[0] === 'marks' && key[1] === '') return 'Yours'
  return LABELS[String(key[0])] ?? String(key[0])
}

/** The reads whose data is older than their poll interval and a grace, except a refresh without failures. */
export function staleReads(reads: readonly PolledRead[], now: number): StaleRead[] {
  return reads
    .filter((read) => !read.refreshing && read.updatedAt > 0 && now - read.updatedAt > read.intervalMs + STALE_GRACE_MS)
    .map((read) => ({
      label: labelOf(read.key),
      ageMs: now - read.updatedAt,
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
