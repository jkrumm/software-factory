/** How often a stream-fed query refetches while the stream is not on time. */
export const POLL_MS = 15_000
/**
 * The plan roadmap reads every Issue and plan, so no change refetches it at once: it is read again this long after its last
 * read, and a burst of changes costs one read.
 */
export const ROADMAP_DEBOUNCE_MS = 60_000
/**
 * The reads a change does not move by station: a change reads one at once, then no sooner than this again, so a busy factory
 * never has a page read it more often than the poll it replaced. `now` and the agents at work keep their own, faster pace.
 */
export const PACE_MS: Readonly<Record<string, number>> = {
  needs: POLL_MS,
  yours: POLL_MS,
  settled: POLL_MS,
  'look-at': POLL_MS,
  faults: POLL_MS,
  // an agent's every step moves it, and its loads are a minute old anyway
  places: 30_000,
  pulse: POLL_MS,
  limit: 60_000,
  limits: 60_000,
  bottleneck: 60_000,
  changes: 60_000,
}

/** The list of chats is read at most this often after changes. */
export const THREADS_GAP_MS = 5_000

/**
 * The Overview's read (`now`) follows the stream at its own pace: read this long after a change, so a burst is one read,
 * and never sooner than `NOW_GAP_MS` after the last read began. Together with the read itself a change of station is on
 * screen within 2 seconds.
 */
export const NOW_AFTER_MS = 250
export const NOW_GAP_MS = 1_000

/** A query whose last answer was a 404 stops polling: nothing changes under a number that no Issue has. */
export const unlessMissing = (every: number, status: number | null): number | false => (status === 404 ? false : every)

export interface FocusedElement {
  tagName: string
  isContentEditable: boolean
}

const isField = (element: FocusedElement | null): boolean =>
  element !== null && (element.isContentEditable || element.tagName === 'INPUT' || element.tagName === 'TEXTAREA')

/** A reload must not eat what the owner is typing: not while a field has focus, nor while a textarea holds a draft. */
export const safeToReload = (focused: FocusedElement | null, hasDraft: boolean): boolean =>
  !isField(focused) && !hasDraft

/**
 * When the page may load a new bundle: the worker just took over, the tab was hidden, the owner navigates, or a lazy chunk
 * of the old build is gone (`broken`). A quiet tab is no moment: someone reading sends no input for minutes.
 */
export type ReloadMoment = 'activated' | 'hidden' | 'navigation' | 'broken'

/**
 * Whether the page reloads now. Never while something is typed. At the moment the worker takes over only a screen that is
 * blocked on the new bundle (it has no data to show) reloads; every other screen waits for the tab to be hidden or the owner to navigate, so a new
 * bundle never interrupts reading and never shows a banner.
 */
export const reloadNow = (
  moment: ReloadMoment,
  state: { waiting: boolean; blocked: boolean; focused: FocusedElement | null; hasDraft: boolean },
): boolean => state.waiting && safeToReload(state.focused, state.hasDraft) && (moment !== 'activated' || state.blocked)

/** What a stream frame says about a change; only the fields that decide which queries it can alter. */
export interface Change {
  kind: string
  subject?: string | null
  ref: string | null
  issue?: number | null
  detail?: Record<string, unknown>
}

type Key = readonly unknown[]
export type KeyPredicate = (key: Key) => boolean

/** Slower-moving figures over windows of history: they refetch on the longer debounce. */
export const AGGREGATE_ROOTS = ['kpis', 'friction', 'finders', 'judgments', 'agents', 'flow-trend', 'project-hygiene']
/** What `needs`, `flow`, `chain` and `pulse` read: Issues, their Decisions, artifacts, Errands and quarantined signals. Hook events (`session`) are not among them. */
const LISTED_KINDS = new Set(['issue', 'decision', 'artifact', 'errand', 'signal'])

const ISSUE_ID = /^(?:issue_)?([1-9][0-9]*)$/

/** The number of the Issue an id or ref names (`12` or `issue_12`), or null. */
export function issueNumber(id: string | null | undefined): number | null {
  const match = id ? ISSUE_ID.exec(id) : null
  return match?.[1] ? Number(match[1]) : null
}

const changeIssue = (change: Change): number | null => change.issue ?? issueNumber(change.ref)
const named = (change: Change, field: string): string | null => {
  const value = change.detail?.[field]
  return typeof value === 'string' ? value : null
}

const KNOWN_KINDS = new Set([
  'issue',
  'session',
  'decision',
  'artifact',
  'errand',
  'signal',
  'thread',
  'queue',
  'plan',
  'place',
  'agent',
])
const isKnownKind = (kind: string): boolean => KNOWN_KINDS.has(kind)

type RootRule = (change: Change, key: Key) => boolean

const listsAffected: RootRule = (change) => LISTED_KINDS.has(change.kind) || !isKnownKind(change.kind)
const errandsAffected: RootRule = (change) => change.kind === 'errand' || !isKnownKind(change.kind)
const issueAffected: RootRule = (change, key) => {
  const number = changeIssue(change)
  return number === null || number === issueNumber(String(key[1]))
}

const anyChange: RootRule = () => true
/** Left to its own cadence (`ROADMAP_DEBOUNCE_MS`; `now`: the pacer of `live.ts`). A gap in the stream still refetches it. */
const debouncedRoot: RootRule = () => false

/** A change of one of `kinds`, or of a kind this does not know. */
const on =
  (...kinds: string[]): RootRule =>
  (change) =>
    kinds.includes(change.kind) || !isKnownKind(change.kind)
const either =
  (...rules: RootRule[]): RootRule =>
  (change, key) =>
    rules.some((rule) => rule(change, key))
/** The host's readings (`load`, once a minute) and the accounts' (`account`, every 5 minutes): the `place` kind. */
const reading =
  (subject: 'load' | 'account'): RootRule =>
  (change) =>
    (change.kind === 'place' && change.subject === subject) || !isKnownKind(change.kind)
const machines = reading('load')
const accounts = reading('account')
/** What the factory's history draws: the accounts' hours and the Issues. */
const history = either(accounts, on('issue'))
/** What an agent does: its turns (`session`), its steps and its shifts. */
const agentMoved = on('agent', 'session', 'issue')

/**
 * Every root (`queryKey[0]`) of a `pushed` query, with the changes that can alter it. The account and machine readings
 * (not in the stream), a project's setup, the host history and the throughput read are not pushed: no change refetches them.
 */
const BY_ROOT: Record<string, RootRule> = {
  now: debouncedRoot,
  'flow-map': debouncedRoot,
  needs: listsAffected,
  yours: listsAffected,
  settled: listsAffected,
  // the stream carries it (`at-work-push.ts`): no change reads it again, a gap does
  'at-work': debouncedRoot,
  'look-at': listsAffected,
  flow: listsAffected,
  'issue-cards': (change) => change.kind === 'issue' || !isKnownKind(change.kind),
  chain: either(listsAffected, on('queue')),
  pulse: listsAffected,
  faults: listsAffected,
  left: listsAffected,
  'plan-roadmap': debouncedRoot,
  'plan-graph': debouncedRoot,
  'plan-words': either(chatViewAffected, on('plan')),
  runway: debouncedRoot,
  queue: either(listsAffected, on('queue')),
  'project-index': either(listsAffected, on('plan')),
  'project-page': either(listsAffected, on('plan')),
  'project-plan': either(listsAffected, on('plan')),
  places: either(machines, on('agent')),
  host: machines,
  'macbook-mode': machines,
  machines,
  'machine-use': machines,
  accounts,
  'thread-tiers': either(accounts, on('thread')),
  limit: history,
  limits: history,
  bottleneck: history,
  changes: history,
  way: on('issue'),
  'flow-list': on('issue', 'agent', 'queue'),
  'standing-agent': on('issue', 'agent'),
  team: on('agent', 'issue'),
  shipped: on('issue'),
  'thread-results': on('issue'),
  'product-shipped': on('issue'),
  'products-live': on('issue', 'plan'),
  'impact-shipped': on('issue'),
  'impact-finders': on('issue'),
  insights: on('issue'),
  'decision-results': on('issue', 'decision'),
  'fix-follow': on('issue'),
  'ship-went': on('issue'),
  spans: either(issueAffected, on('agent')),
  chat: threadAffected,
  'talk-marks': threadAffected,
  errands: errandsAffected,
  marks: anyChange,
  thread: chatViewAffected,
  // the whole list costs most of a second: paced (`threadsMoved`)
  threads: debouncedRoot,
  'thread-notes': chatViewAffected,
  library: listsAffected,
  issue: issueAffected,
  decision: (change, key) => detailAffects(change, 'decision', String(key[1])),
  artifact: (change, key) => detailAffects(change, 'artifact', String(key[1])),
  'artifact-plans': (change, key) => detailAffects(change, 'artifact', String(key[1])),
  // the older pages (`['artifact-list', 'older', …]`) are many reads: only a change to an artifact reads them again
  // one chat's documents too: they move when an artifact or the chat does
  'artifact-list': (change, key) =>
    (key[1] !== 'older' && key[1] !== 'thread') ||
    change.kind === 'artifact' ||
    (key[1] === 'thread' && change.kind === 'thread') ||
    !isKnownKind(change.kind),
  'artifact-collections': anyChange,
  seats: anyChange,
  'capacity-loop': anyChange,
  ...Object.fromEntries(AGGREGATE_ROOTS.map((root) => [root, anyChange])),
}

/**
 * A chat's page and what stands beside it: not an agent's turns and steps, which only move the stations of its cards,
 * and those the stream carries.
 */
function chatViewAffected(change: Change): boolean {
  return ['thread', 'issue', 'decision'].includes(change.kind) || !isKnownKind(change.kind)
}

/**
 * A chat moves by its own change kind; a state an act shows moves with its Issue, and the station of a card with its
 * agent's turns and steps.
 */
function threadAffected(change: Change): boolean {
  return ['thread', 'issue', 'session', 'agent', 'decision'].includes(change.kind) || !isKnownKind(change.kind)
}

/**
 * Whether a change can alter what `/v1/now` counts. An agent's turns and steps count nothing: they move its station,
 * which the stream carries.
 */
export const altersNow = (change: Change): boolean => either(listsAffected, machines, on('queue'))(change, ['now'])

/** Whether a change can alter how work flows, where each change stands among it. */
export const altersFlowMap = (change: Change): boolean =>
  either(listsAffected, agentMoved, machines, on('queue'))(change, ['flow-map'])

/** Whether a change can alter the list of chats. */
export const threadsMoved = (change: Change): boolean => on('thread', 'issue')(change, ['threads'])

/** Whether a change can alter the plans as they are drawn: a plan's rows, or what became of an Issue. */
export const plansMoved = (change: Change): boolean => either(listsAffected, on('plan'))(change, ['plan-roadmap'])

export const STREAM_ROOTS = Object.keys(BY_ROOT)

/**
 * The pushed queries one change can alter. Conservative: a change with a kind this does not know alters everything, and a
 * per-Issue query is spared only when the change names another Issue.
 */
export const affected =
  (change: Change): KeyPredicate =>
  (key) =>
    (BY_ROOT[String(key[0])] ?? anyChange)(change, key)

/** A Decision or artifact page: its own kind of change when it names it (or names nothing), or any Issue's state moving. */
function detailAffects(change: Change, kind: 'decision' | 'artifact', id: string): boolean {
  if (!isKnownKind(change.kind)) return true
  if (change.kind === kind) {
    const target = named(change, kind)
    return target === null || target === id
  }
  return change.kind === 'issue'
}
