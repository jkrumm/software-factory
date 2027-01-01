import { type KeptRead, movesRead } from '@software-factory/contract'

/** How often a stream-fed query refetches while the stream is not on time. */
export const POLL_MS = 15_000
/**
 * The plan roadmap reads every Issue and plan, so no change refetches it at once: it is read again this long after its last
 * read, and a burst of changes costs one read.
 */
export const ROADMAP_DEBOUNCE_MS = 60_000
/** The reads that fall due go out together, one request at most this often (`createDueReads`). */
export const DUE_SPACING_MS = 10_000
/**
 * A list is read at once on a change after a quiet spell, then no sooner than this again. No station travels with it (the
 * stream carries those), so on a busy factory a page reads each once a minute.
 */
const LIST_MS = 60_000
/** Figures over hours and days, which a minute adds nothing to. */
const HISTORY_MS = 120_000
/** And this often for a chat's own words, which are read at once after a quiet spell. */
export const URGENT_SPACING_MS = 7_000

/**
 * The reads a change does not move by station, and how often each is read at most. What waits for him (`needs`, `yours`)
 * keeps up with the counts the stream carries: a request leaves at most every `DUE_SPACING_MS` however many reads are
 * due, so a list with that gap adds none.
 */
export const PACE_MS: Readonly<Record<string, number>> = {
  needs: DUE_SPACING_MS,
  queue: LIST_MS,
  yours: DUE_SPACING_MS,
  settled: LIST_MS,
  'look-at': LIST_MS,
  faults: LIST_MS,
  places: LIST_MS,
  pulse: LIST_MS,
  limit: HISTORY_MS,
  limits: HISTORY_MS,
  bottleneck: HISTORY_MS,
  changes: HISTORY_MS,
  'thread-results': LIST_MS,
  product: LIST_MS,
  ended: LIST_MS,
  products: HISTORY_MS,
  'flow-shipped': LIST_MS,
  // the rail's count of new documents is on every page; a new document still shows within 10 s
  library: DUE_SPACING_MS,
}

/** The list of chats is read at most this often after a chat changed: a dot he read away goes on his other pages too. */
export const THREADS_GAP_MS = 5_000
/** The list of chats, a chat and its plan words are read at most this often for what an Issue moved. */
export const CHAT_GAP_MS = 30_000
/** Counts of another window or stretch than the stream carries (`now-push.ts`): two changes in a row are both on screen within 5 seconds. */
export const COUNTS_GAP_MS = 4_000

/**
 * A paced read is read this long after a change, so a burst is one read. `NOW_GAP_MS` is the pace of the flow map, which
 * shows where each change stands: with the read itself a move is on screen within 2 seconds.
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
 * of the old build is gone (`broken`). A visible tab nobody touches has a rule of its own (`untouchedReload`).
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

/** A visible tab with no input for this long is one nobody reads. */
const UNTOUCHED_MS = 30 * 60_000
/** A tick this late means the device slept: whoever woke it is about to read. */
export const LATE_TICK_MS = 2 * 60_000

/**
 * Whether a visible page nobody touches loads the waiting bundle: it was open and awake the whole time, the server
 * answers, and there is nothing a reload would take away (typed words, or an open panel or menu).
 */
export const untouchedReload = (state: {
  waiting: boolean
  visible: boolean
  online: boolean
  idleMs: number
  sinceTickMs: number
  words: boolean
  layer: boolean
}): boolean =>
  state.waiting &&
  state.visible &&
  state.online &&
  state.idleMs >= UNTOUCHED_MS &&
  state.sinceTickMs <= LATE_TICK_MS &&
  !state.words &&
  !state.layer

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
export const AGGREGATE_ROOTS = ['kpis', 'friction', 'agents', 'project-hygiene']
/** The roots a change reads at once, on purpose. A root with no pace in `live.ts` must stand here. */
export const UNPACED: ReadonlySet<string> = new Set([
  // one thing he has open: its page shows the change that moved it
  'issue',
  'decision',
  'artifact',
  'artifact-plans',
  'chat',
  'spans',
  'way',
  'ship-went',
  'fix-follow',
  // lists and figures of one page or panel, read only while that is open
  'chain',
  'left',
  'flow-list',
  'standing-agent',
  'team',
  'shipped',
  'errands',
  'marks',
  'issue-cards',
  'artifact-list',
  'artifact-collections',
  'project-index',
  'project-page',
  'project-plan',
  'products-live',
  'impact-finders',
  'insights',
  'decision-results',
  // the host's and the accounts' readings, which change once a minute or less
  'host',
  'macbook-mode',
  'machine-use',
  'ci-products',
  'accounts',
  'thread-tiers',
  // the slow tier: the binding debounces these longer
  ...AGGREGATE_ROOTS,
])

/** What `chain`, the queue and the library read: Issues, their Decisions, artifacts, Errands and quarantined signals. Hook events (`session`) are not among them. */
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
/** A read the server keeps an answer of: read again for exactly the changes that drop that answer. */
const kept =
  (read: KeptRead): RootRule =>
  (change) =>
    movesRead(read, change)
/** Left to its own cadence (`live.ts`: a due read, its own pacer or the stream's push). A gap in the stream still refetches it. */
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

/** A chat's agent sends one at every hook of its session: it says what the agent is at, not that the chat got a word. */
export const isAgentHook = (change: Change): boolean => change.kind === 'thread' && change.subject === 'agent'

/** A chat changed by a word, an act or a mark. */
const said: RootRule = (change) => on('thread')(change, ['thread']) && !isAgentHook(change)

/**
 * Every root (`queryKey[0]`) of a `pushed` query, with the changes that can alter it. The account and machine readings
 * (not in the stream), a project's setup, the host history and the throughput read are not pushed: no change refetches them.
 */
const BY_ROOT: Record<string, RootRule> = {
  now: debouncedRoot,
  'flow-map': debouncedRoot,
  needs: kept('needs'),
  yours: kept('yours'),
  settled: kept('settled'),
  // the stream carries it (`at-work-push.ts`): no change reads it again, a gap does
  'at-work': debouncedRoot,
  'look-at': kept('look-at'),
  'issue-cards': (change) => change.kind === 'issue' || !isKnownKind(change.kind),
  chain: either(listsAffected, on('queue')),
  pulse: kept('pulse'),
  faults: kept('faults'),
  left: listsAffected,
  'plan-roadmap': debouncedRoot,
  'plan-graph': debouncedRoot,
  // a message and an act on it at once; what an Issue or a plan moved, at its own pace (`live.ts`)
  'plan-words': said,
  queue: either(listsAffected, on('queue')),
  'project-index': kept('project-index'),
  'project-page': either(listsAffected, on('plan')),
  'project-plan': either(listsAffected, on('plan')),
  places: either(machines, on('agent')),
  host: machines,
  'macbook-mode': machines,
  'machine-use': machines,
  // the CI ledger writes no change of its own: a ship is the nearest one
  'ci-products': on('issue'),
  accounts,
  'thread-tiers': either(accounts, said),
  limit: history,
  limits: history,
  bottleneck: history,
  changes: history,
  way: on('issue'),
  'flow-list': on('issue', 'agent', 'queue'),
  'standing-agent': on('issue', 'agent'),
  team: on('agent', 'issue'),
  shipped: on('issue'),
  ended: on('issue'),
  'flow-shipped': on('issue'),
  'thread-results': on('issue'),
  'products-live': on('issue', 'plan'),
  product: on('issue', 'plan', 'decision'),
  products: on('issue', 'plan'),
  'impact-finders': on('issue'),
  insights: on('issue'),
  'decision-results': on('issue', 'decision'),
  'fix-follow': on('issue'),
  'ship-went': on('issue'),
  spans: either(issueAffected, on('agent')),
  chat: threadAffected,
  // a mark is a word or an answer: no hook writes one. The agent's own page (`chat`) does show what a hook says
  'talk-marks': (change) => threadAffected(change) && !isAgentHook(change),
  errands: errandsAffected,
  marks: anyChange,
  thread: said,
  // the whole list costs most of a second: paced (`threadsMoved`)
  threads: debouncedRoot,
  'thread-notes': said,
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
    (key[1] === 'thread' && change.kind === 'thread' && !isAgentHook(change)) ||
    !isKnownKind(change.kind),
  'artifact-collections': anyChange,
  ...Object.fromEntries(AGGREGATE_ROOTS.map((root) => [root, anyChange])),
}

/**
 * What moves a chat's page besides its own messages: the Issues and questions of its cards. Not an agent's turns and
 * steps, which only move a card's station, and that the stream carries.
 */
export const chatCardsMoved = (change: Change): boolean => on('issue', 'decision')(change, ['thread'])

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
export const altersNow = (change: Change): boolean => movesRead('now', change)

/** Whether a change can alter how work flows, where each change stands among it. */
export const altersFlowMap = (change: Change): boolean =>
  either(listsAffected, agentMoved, machines, on('queue'))(change, ['flow-map'])

/** Whether a chat changed, and so the list of chats; what an Issue or its agent moves in it is paced slower. */
export const threadsMoved = (change: Change): boolean => on('thread')(change, ['threads']) && !isAgentHook(change)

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
