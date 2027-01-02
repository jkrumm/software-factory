import { causeInSentence, causeOf, isCausedKind } from './causes.ts'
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
  notStarted: 'queued',
  inWork: 'at work',
  checking: 'proving',
}

/** Who ends a reason: the owner, a machine, the clock, another person. */
export const REASON_ENDERS = ['you', 'machine', 'clock', 'person'] as const
export type ReasonEnder = (typeof REASON_ENDERS)[number]

/** A queue reason as stored: why a queued Issue stays queued, the history kinds included. */
export type QueueKind = StoredQueueKind

/** Every stored kind: a state with no reason of its own, a queue reason or none (a queued Issue nothing keeps out), a wait. */
export type ReasonKind = 'settling' | 'working' | 'watching' | QueueKind | 'none' | WaitKind

/** What ends each queue reason, in the words a screen shows. A `Record` over the kinds: a new one fails `tsc` until it has its line. */
export const QUEUE_ENDS: Record<QueueKind | 'settling', string> = {
  settling: 'starts once it is filed',
  chain: 'starts once the other change is live',
  line: 'starts once the red line is fixed',
  finalizing: 'starts once the running attempt has ended',
  spec: 'starts once you answer the Spec',
  date: 'starts on its date',
  gate: 'starts once its gate passes',
  plan_paused: 'starts once the plan is resumed',
  plan_shelved: 'starts once the plan is resumed',
  plan_later: 'starts once the plan is promoted',
  unknown_project: 'starts once its project is known',
  drain: 'starts once the queue runs again',
  doctor: 'starts once the project passes its check',
  boot: 'starts after the boot grace',
  load: 'starts when the machine has room',
  memory: 'starts when the memory has room',
  disk: 'starts when the disk has room',
  tests: 'starts when the test line is short',
  lane: 'starts when the lane is free',
  claim: "starts when one of the product's agents ends",
  window: 'starts when an account window opens',
  cap: 'starts when an account has room',
  aim: 'starts when a running agent ends',
}

/** What ends a queue reason; a kind without a line reads as waiting. */
export const queueEndsWords = (kind: string): string => (QUEUE_ENDS as Record<string, string>)[kind] ?? 'waits'

/** What ends a wait that the reason's kind alone would not: the owner's own, and a group only partly the owner's. */
export const OWNER_ENDS = {
  gate: 'starts when you answer',
  broken: 'starts once you mend the other change',
  mixed: 'some start only when you act',
  yours: 'starts when you act',
} as const

/** The cause of a queue reason by its name; a kind with no cause reads as itself. */
export const limitName = (reason: string): string => (isCausedKind(reason) ? causeOf(reason).word : reason)

export interface ReasonRow {
  count: ReasonCount
  /** its cause's word (`causes.ts`) as it reads inside a sentence: "host load", "waits for a date" */
  word: string
  /** who ends it; `external` is a reviewer's, whatever the poll that wakes it (`WAITS.external.exit`) */
  ends: ReasonEnder
  /** no admission answers the kind any more (`HISTORY_QUEUE_KINDS`) */
  history?: true
}

const wordOf = (kind: ReasonKind): string => causeInSentence(causeOf(kind).word)

/** What the owner paused or put off shows; it never counts as waiting for him. */
export const PAUSED_WORD = wordOf('paused')

/** What waits for the owner's act shows. */
export const ON_YOU_WORD = wordOf('decision')

/** The words a host-held Issue shows: what the queue counts as waiting on the host (`planContextOf`). */
export const HOST_WAIT_WORDS: ReadonlySet<string> = new Set(
  (['load', 'memory', 'boot', 'disk', 'aim'] as const).map(wordOf),
)

const row = (kind: ReasonKind, count: ReasonCount, ends: ReasonEnder): ReasonRow => ({
  count,
  word: wordOf(kind),
  ends,
})

export const REASONS: Record<ReasonKind, ReasonRow> = {
  // Queued
  settling: row('settling', 'notStarted', 'machine'),
  finalizing: row('finalizing', 'notStarted', 'machine'),
  unknown_project: row('unknown_project', 'notStarted', 'machine'),
  doctor: row('doctor', 'notStarted', 'machine'),
  drain: row('drain', 'notStarted', 'you'),
  plan_paused: row('plan_paused', 'notStarted', 'you'),
  plan_later: row('plan_later', 'notStarted', 'you'),
  chain: row('chain', 'notStarted', 'machine'),
  line: row('line', 'notStarted', 'machine'),
  load: row('load', 'notStarted', 'machine'),
  memory: row('memory', 'notStarted', 'machine'),
  boot: row('boot', 'notStarted', 'machine'),
  disk: row('disk', 'notStarted', 'machine'),
  tests: row('tests', 'notStarted', 'machine'),
  aim: row('aim', 'notStarted', 'machine'),
  claim: row('claim', 'notStarted', 'machine'),
  lane: row('lane', 'notStarted', 'machine'),
  window: row('window', 'notStarted', 'clock'),
  none: row('none', 'notStarted', 'machine'),
  date: row('date', 'notStarted', 'clock'),
  gate: row('gate', 'notStarted', 'machine'),
  // history: stored intervals and older reads still carry these
  spec: { ...row('spec', 'notStarted', 'you'), history: true },
  cap: { ...row('cap', 'notStarted', 'machine'), history: true },
  plan_shelved: { ...row('plan_shelved', 'notStarted', 'you'), history: true },
  // At work
  working: row('working', 'inWork', 'machine'),
  timer: row('timer', 'inWork', 'clock'),
  decision: row('decision', 'inWork', 'you'),
  review: row('review', 'inWork', 'you'),
  errand: row('errand', 'inWork', 'you'),
  paused: row('paused', 'inWork', 'you'),
  dependency: row('dependency', 'inWork', 'machine'),
  external: row('external', 'inWork', 'person'),
  release: row('release', 'inWork', 'machine'),
  wall: row('wall', 'inWork', 'clock'),
  unreported: row('unreported', 'inWork', 'machine'),
  blocked: row('blocked', 'inWork', 'machine'),
  lead_gone: row('lead_gone', 'inWork', 'machine'),
  regressed: row('regressed', 'inWork', 'machine'),
  // Checking
  watching: row('watching', 'checking', 'machine'),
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
