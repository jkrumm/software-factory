import { STORED_QUEUE_KINDS, type StoredQueueKind } from './capacity.ts'
import { type WaitKind, WAIT_KINDS } from './vocab.ts'
import type { WorkInput } from './work-words.ts'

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

/** A queue reason as stored: why a queued Issue stays queued, the history kinds included. */
export type QueueKind = StoredQueueKind

/** Every stored kind: a state with no reason of its own, a queue reason or none (a queued Issue nothing keeps out), a wait. */
export type ReasonKind = 'settling' | 'working' | 'watching' | QueueKind | 'none' | WaitKind

/**
 * What each queue reason is, as a name: the Pulse's headline and Engine card, the Capacity screen and its queue table all
 * read it here, so one limit has one name. `settling` is no queue reason but is named where one is.
 */
const LIMIT_NAMES: Record<QueueKind | 'settling', string> = {
  settling: 'Being filed',
  chain: 'Another Issue',
  line: 'A stopped line',
  finalizing: 'Attempts finishing',
  spec: 'A Spec at the owner',
  date: 'A date',
  gate: 'A gate',
  plan_paused: 'A paused plan',
  plan_shelved: 'A shelved plan',
  unknown_project: 'An unknown project',
  drain: 'A drain',
  doctor: 'A red doctor',
  boot: 'The boot grace',
  load: 'Host load',
  memory: 'Host memory',
  disk: 'Free disk',
  tests: 'The test line',
  lane: "A lane's cap",
  claim: 'A free claim in the repo',
  window: 'An account whose window is closed',
  cap: 'An account at its lead cap',
  aim: 'The lead aim',
}

/** The name of a limit; a reason with no name reads as itself. */
export const limitName = (reason: string): string => (LIMIT_NAMES as Record<string, string>)[reason] ?? reason

/** The same name as it reads inside a sentence. */
export const limitInSentence = (reason: string): string => {
  const name = limitName(reason)
  return name.charAt(0).toLowerCase() + name.slice(1)
}

export interface ReasonRow {
  count: ReasonCount
  /** the reason in the words a screen shows: "the host", "your switch", "on a timer" */
  word: string
  /** who ends it; `external` is a reviewer's, whatever the poll that wakes it (`WAITS.external.exit`) */
  ends: ReasonEnder
  /** no admission answers the kind any more (`HISTORY_QUEUE_KINDS`) */
  history?: true
}

/** The word a host-held Issue shows: the one the queue counts as waiting on the host (`planContextOf`). */
export const HOST_WAIT_WORD = 'the host'

const row = (count: ReasonCount, word: string, ends: ReasonEnder): ReasonRow => ({ count, word, ends })

export const REASONS: Record<ReasonKind, ReasonRow> = {
  // Not started
  settling: row('notStarted', 'cannot run here', 'machine'),
  finalizing: row('notStarted', 'cannot run here', 'machine'),
  unknown_project: row('notStarted', 'cannot run here', 'machine'),
  doctor: row('notStarted', 'cannot run here', 'machine'),
  drain: row('notStarted', 'your switch', 'you'),
  plan_paused: row('notStarted', 'your switch', 'you'),
  plan_shelved: row('notStarted', 'your switch', 'you'),
  chain: row('notStarted', 'on another Issue', 'machine'),
  line: row('notStarted', 'red line', 'machine'),
  load: row('notStarted', HOST_WAIT_WORD, 'machine'),
  memory: row('notStarted', HOST_WAIT_WORD, 'machine'),
  boot: row('notStarted', HOST_WAIT_WORD, 'machine'),
  disk: row('notStarted', HOST_WAIT_WORD, 'machine'),
  tests: row('notStarted', 'the test line', 'machine'),
  aim: row('notStarted', HOST_WAIT_WORD, 'machine'),
  claim: row('notStarted', 'the repo', 'machine'),
  lane: row('notStarted', 'the repo', 'machine'),
  window: row('notStarted', 'the accounts', 'clock'),
  none: row('notStarted', 'the accounts', 'machine'),
  date: row('notStarted', 'not before a date', 'clock'),
  gate: row('notStarted', 'on a gate', 'machine'),
  // history: stored intervals and older reads still carry these
  spec: { ...row('notStarted', 'on you', 'you'), history: true },
  cap: { ...row('notStarted', 'the accounts', 'machine'), history: true },
  // In work
  working: row('inWork', 'running', 'machine'),
  timer: row('inWork', 'on a timer', 'clock'),
  decision: row('inWork', 'on you', 'you'),
  review: row('inWork', 'on you', 'you'),
  errand: row('inWork', 'on you', 'you'),
  paused: row('inWork', 'on you', 'you'),
  dependency: row('inWork', 'on another Issue', 'machine'),
  external: row('inWork', 'on a reviewer', 'person'),
  wall: row('inWork', 'stalled', 'clock'),
  unreported: row('inWork', 'stalled', 'machine'),
  blocked: row('inWork', 'stalled', 'machine'),
  lead_gone: row('inWork', 'stalled', 'machine'),
  regressed: row('inWork', 'stalled', 'machine'),
  // Checking
  watching: row('checking', 'the watch', 'machine'),
}

export const isQueueKind = (kind: string): kind is QueueKind => (STORED_QUEUE_KINDS as readonly string[]).includes(kind)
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
