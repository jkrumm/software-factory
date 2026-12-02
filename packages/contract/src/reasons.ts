import { QUEUE_REASONS } from './capacity.ts'
import { type WaitKind, WAIT_KINDS } from './vocab.ts'
import type { Work, WorkInput } from './work-words.ts'

/**
 * The one table that says why an open Issue stands where it does (`docs/language.md` "Where work stands"). Every stored
 * kind has a row: the states `settling`, `working` and `watching`, the queue reasons and none, the waits. A row gives the
 * count the Issue is in, the word a screen shows for the reason, and who ends it. The table is a `Record` over the kinds
 * with no default: a kind added to a list fails `tsc` until it has a row here, and a screen never invents a word for it.
 */

/** The three counts of open Issues: before a lead has it, a lead has it, its check is pending. */
export const REASON_COUNTS = ['notStarted', 'inWork', 'checking'] as const
export type ReasonCount = (typeof REASON_COUNTS)[number]

/** The count in the words a screen shows. */
export const REASON_COUNT_WORDS: Record<ReasonCount, string> = {
  notStarted: 'not started',
  inWork: 'in work',
  checking: 'checking',
}

/** Who ends a reason: the owner, a machine, the clock, another person. */
export const REASON_ENDERS = ['you', 'machine', 'clock', 'person'] as const
export type ReasonEnder = (typeof REASON_ENDERS)[number]

/** A queue reason: why a queued Issue stays queued. */
export type QueueKind = (typeof QUEUE_REASONS)[number]

/** Every stored kind: a state with no reason of its own, a queue reason or none (a queued Issue nothing keeps out), a wait. */
export type ReasonKind = 'settling' | 'working' | 'watching' | QueueKind | 'none' | WaitKind

export interface ReasonRow {
  count: ReasonCount
  /** the reason in the words a screen shows: "the host", "your switch", "on a timer" */
  word: string
  /** who ends it; `external` is a reviewer's, whatever the poll that wakes it (`WAITS.external.exit`) */
  ends: ReasonEnder
  /** the five words the count of work still shows (`workOf`), until the surfaces that read them move to the three counts */
  work: Work
}

const running: Work = { word: 'running', split: null }
const checking: Work = { word: 'checking', split: null }
const paused = (split: Extract<Work, { word: 'paused' }>['split']): Work => ({ word: 'paused', split })
const ready = (split: Extract<Work, { word: 'ready' }>['split']): Work => ({ word: 'ready', split })
const held = (split: Extract<Work, { word: 'held' }>['split']): Work => ({ word: 'held', split })

const row = (count: ReasonCount, word: string, ends: ReasonEnder, work: Work): ReasonRow => ({
  count,
  word,
  ends,
  work,
})

export const REASONS: Record<ReasonKind, ReasonRow> = {
  // Not started
  settling: row('notStarted', 'cannot run here', 'machine', held('settling')),
  finalizing: row('notStarted', 'cannot run here', 'machine', held('settling')),
  unknown_project: row('notStarted', 'cannot run here', 'machine', held('settling')),
  doctor: row('notStarted', 'cannot run here', 'machine', held('settling')),
  drain: row('notStarted', 'your switch', 'you', held('drain')),
  chain: row('notStarted', 'on another Issue', 'machine', held('issue')),
  line: row('notStarted', 'red line', 'machine', held('line')),
  load: row('notStarted', 'the host', 'machine', ready('host')),
  memory: row('notStarted', 'the host', 'machine', ready('host')),
  boot: row('notStarted', 'the host', 'machine', ready('host')),
  disk: row('notStarted', 'the host', 'machine', ready('host')),
  tests: row('notStarted', 'the host', 'machine', ready('host')),
  aim: row('notStarted', 'the host', 'machine', ready('host')),
  claim: row('notStarted', 'the repo', 'machine', ready('repo')),
  lane: row('notStarted', 'the repo', 'machine', ready('repo')),
  window: row('notStarted', 'the accounts', 'clock', ready('account')),
  none: row('notStarted', 'the accounts', 'machine', ready('seat')),
  date: row('notStarted', 'not before a date', 'clock', held('date')),
  // history: no admission answers these any more, stored intervals and older reads still carry them
  spec: row('notStarted', 'on you', 'you', held('spec')),
  cap: row('notStarted', 'the accounts', 'machine', ready('account')),
  // In work
  working: row('inWork', 'running', 'machine', running),
  timer: row('inWork', 'on a timer', 'clock', paused('timer')),
  decision: row('inWork', 'on you', 'you', paused('you')),
  review: row('inWork', 'on you', 'you', paused('you')),
  errand: row('inWork', 'on you', 'you', paused('you')),
  paused: row('inWork', 'on you', 'you', paused('you')),
  dependency: row('inWork', 'on another Issue', 'machine', paused('issue')),
  external: row('inWork', 'on a reviewer', 'person', paused('issue')),
  wall: row('inWork', 'stalled', 'clock', paused('stalled')),
  unreported: row('inWork', 'stalled', 'machine', paused('stalled')),
  blocked: row('inWork', 'stalled', 'machine', paused('stalled')),
  lead_gone: row('inWork', 'stalled', 'machine', paused('stalled')),
  regressed: row('inWork', 'stalled', 'machine', paused('stalled')),
  // Checking
  watching: row('checking', 'the watch', 'machine', checking),
}

export const isQueueKind = (kind: string): kind is QueueKind => (QUEUE_REASONS as readonly string[]).includes(kind)
const isWaitKind = (kind: string): kind is WaitKind => (WAIT_KINDS as readonly string[]).includes(kind)

/** The kind an open Issue is stored under; an unknown kind is an error, not a word. */
function kindOf(input: WorkInput): ReasonKind | null {
  switch (input.state) {
    case 'working':
    case 'watching':
    case 'settling':
      return input.state
    case 'queued': {
      const kind = input.queueKind ?? null
      if (kind === null) return 'none'
      if (!isQueueKind(kind)) throw new Error(`no row in the reason table for the queue reason "${kind}"`)
      return kind
    }
    case 'waiting': {
      const kind = input.waitReason ?? null
      if (kind === null || !isWaitKind(kind)) throw new Error(`no row in the reason table for the wait "${kind}"`)
      return kind
    }
    default:
      return null
  }
}

/** The row an open Issue stands under, with its kind; null for a closed one. */
export function reasonOf(input: WorkInput): (ReasonRow & { kind: ReasonKind }) | null {
  const kind = kindOf(input)
  return kind === null ? null : { kind, ...REASONS[kind] }
}
