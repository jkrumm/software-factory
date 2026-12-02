import * as z from 'zod'
import { REASON_COUNTS, REASONS, reasonOf } from './reasons.ts'
import { UNSTARTED_ISSUE_STATES } from './vocab.ts'

/**
 * Where work stands, in the five words every surface shares (`docs/language.md` "Where work stands"). A word is a view
 * over the stored state, the wait reason and the queue reason, never a stored value: `workOf` is the one function that
 * puts an open Issue under exactly one word, so `running + paused + ready + held + checking` is the number of open Issues
 * whichever surface counts them. Plan rows not yet filed are Planned and are not Issues: they are never part of it.
 */
export const WORK_WORDS = ['running', 'paused', 'ready', 'held', 'checking'] as const
export type WorkWord = (typeof WORK_WORDS)[number]

/** The two groups the words add up to: started (a lead began) and not started. `checking` is its own small count. */
export const WORK_GROUPS = { started: ['running', 'paused'], notStarted: ['ready', 'held'] } as const

/** Paused, by who or what it waits for: the owner, a clock, another Issue, or a stall nobody asked for. */
export const PAUSED_SPLITS = ['you', 'timer', 'issue', 'stalled'] as const
export type PausedSplit = (typeof PAUSED_SPLITS)[number]

/** Ready, by the one limit that holds it: its turn, the host, the repo's claims, the account's window. */
export const READY_LIMITS = ['seat', 'host', 'repo', 'account'] as const
export type ReadyLimit = (typeof READY_LIMITS)[number]

/** Held, by what keeps it from starting whatever the capacity: another Issue, a red line, a drain, a Spec, a date, its own setup. */
export const HELD_SPLITS = ['issue', 'line', 'drain', 'spec', 'date', 'settling'] as const
export type HeldSplit = (typeof HELD_SPLITS)[number]

/** What `workOf` needs of an Issue: its stored state, its wait while it waits, its queue reason while it is queued. */
export interface WorkInput {
  state: string
  /** the wait of a `waiting` Issue */
  waitReason?: string | null
  /** the kind of the queue reason of a `queued` Issue; null or absent: nothing keeps it out */
  queueKind?: string | null
}

export type Work =
  | { word: 'running'; split: null }
  | { word: 'checking'; split: null }
  | { word: 'paused'; split: PausedSplit }
  | { word: 'ready'; split: ReadyLimit }
  | { word: 'held'; split: HeldSplit }

/**
 * The word an open Issue stands under, and its split; null for a closed one. The word comes from the reason table
 * (`reasons.ts`): `reasonOf` puts every stored kind in a row, and an unknown kind throws instead of landing under a word.
 */
export const workOf = (input: WorkInput): Work | null => reasonOf(input)?.work ?? null

const splitCounts = <T extends string>(keys: readonly T[]) =>
  z.strictObject(Object.fromEntries(keys.map((key) => [key, z.number().int().min(0)])) as Record<T, z.ZodNumber>)

/**
 * The reasons the first two counts show, in the words a screen shows (`REASONS`): each word once, in table order. Checking
 * has one reason, its own count, and is not among them.
 */
export const REASON_WORDS: readonly string[] = [
  ...new Set(
    Object.values(REASONS)
      .filter((row) => row.count !== 'checking')
      .map((row) => row.word),
  ),
]

/**
 * The counts of a set of open Issues. Three counts add up to the Issues, each with its reasons: `notStarted`, `inWork`
 * and `checking`, and `reasons` is a number per reason word (`REASON_WORDS`) that adds up to `notStarted` plus `inWork`.
 * A reason word can span both counts ("on you" is a Decision's wait and a Spec's), so a screen shows a word beside its count, never files it under one. The five words and their split stay beside them until the surfaces that read them have moved: they add up to the Issues too.
 */
export const WorkCounts = z
  .strictObject({
    /** before a lead has it: ready and held together */
    notStarted: z.number().int().min(0),
    /** a lead has it: running and paused together */
    inWork: z.number().int().min(0),
    /** the Issues of `notStarted` and `inWork` by the reason they stand where they do, per reason word */
    reasons: z.record(z.string(), z.number().int().min(0)),
    /** a lead works now: the Issues in the `working` state */
    running: z.number().int().min(0),
    /** started, held by a named wait */
    paused: z.number().int().min(0),
    /** not started, held only by capacity */
    ready: z.number().int().min(0),
    /** not started, cannot start whatever the capacity */
    held: z.number().int().min(0),
    /** shipped, its check pending */
    checking: z.number().int().min(0),
    split: z.strictObject({
      paused: splitCounts(PAUSED_SPLITS),
      ready: splitCounts(READY_LIMITS),
      held: splitCounts(HELD_SPLITS),
    }),
  })
  .meta({ id: 'WorkCounts' })
export type WorkCounts = z.infer<typeof WorkCounts>

const zeros = <T extends string>(keys: readonly T[]): Record<T, number> =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<T, number>

export const emptyWorkCounts = (): WorkCounts => ({
  notStarted: 0,
  inWork: 0,
  reasons: zeros(REASON_WORDS),
  running: 0,
  paused: 0,
  ready: 0,
  held: 0,
  checking: 0,
  split: { paused: zeros(PAUSED_SPLITS), ready: zeros(READY_LIMITS), held: zeros(HELD_SPLITS) },
})

/** Adds one Issue's `Work` to `counts` in place, the words and their count; a closed one (null) is part of none. */
export function addWork(counts: WorkCounts, work: Work | null): void {
  if (!work) return
  counts[work.word]++
  if (work.word === 'ready' || work.word === 'held') counts.notStarted++
  else if (work.word === 'running' || work.word === 'paused') counts.inWork++
  if (work.word === 'paused') counts.split.paused[work.split]++
  else if (work.word === 'ready') counts.split.ready[work.split]++
  else if (work.word === 'held') counts.split.held[work.split]++
}

/** Adds one open Issue to `counts` in place: the words, the count and the reason it stands under; a closed one is part of none. */
export function addIssue(counts: WorkCounts, input: WorkInput): void {
  const row = reasonOf(input)
  if (!row) return
  addWork(counts, row.work)
  if (row.count !== 'checking') counts.reasons[row.word] = (counts.reasons[row.word] ?? 0) + 1
}

/** Where one open Issue stands in the three counts: the count it is in and the reason word it shows beside it. */
export const Standing = z.strictObject({ count: z.enum(REASON_COUNTS), reason: z.string() }).meta({ id: 'Standing' })
export type Standing = z.infer<typeof Standing>

/** The count and the reason of an open Issue (`reasonOf`); null for a closed one. */
export function standingOf(input: WorkInput): Standing | null {
  const row = reasonOf(input)
  return row ? { count: row.count, reason: row.word } : null
}

/** The counts of a set of Issues; the open Issues are the sum of the five (`openOfWork`) and of the three (`openOfCounts`). */
export function workCountsOf(issues: Iterable<WorkInput>): WorkCounts {
  const counts = emptyWorkCounts()
  for (const issue of issues) addIssue(counts, issue)
  return counts
}

/** Two counts added: a project's counts into the factory's, or the hidden work projects into one. */
export function sumWorkCounts(a: WorkCounts, b: WorkCounts): WorkCounts {
  const sum = emptyWorkCounts()
  for (const word of WORK_WORDS) sum[word] = a[word] + b[word]
  sum.notStarted = a.notStarted + b.notStarted
  sum.inWork = a.inWork + b.inWork
  for (const word of new Set([...Object.keys(a.reasons), ...Object.keys(b.reasons)]))
    sum.reasons[word] = (a.reasons[word] ?? 0) + (b.reasons[word] ?? 0)
  for (const key of PAUSED_SPLITS) sum.split.paused[key] = a.split.paused[key] + b.split.paused[key]
  for (const key of READY_LIMITS) sum.split.ready[key] = a.split.ready[key] + b.split.ready[key]
  for (const key of HELD_SPLITS) sum.split.held[key] = a.split.held[key] + b.split.held[key]
  return sum
}

/** The open Issues the counts hold: Running + Paused + Ready + Held + Checking. */
export const openOfWork = (counts: Pick<WorkCounts, WorkWord>): number =>
  counts.running + counts.paused + counts.ready + counts.held + counts.checking

/** The open Issues the three counts hold: Not started + In work + Checking. */
export const openOfCounts = (counts: Pick<WorkCounts, 'notStarted' | 'inWork' | 'checking'>): number =>
  counts.notStarted + counts.inWork + counts.checking

/** The stored states each word counts (the trend is by state: Ready and Held share `queued`, so it shows their sum, "not started"). */
export const WORK_TREND_STATES = {
  running: ['working'],
  paused: ['waiting'],
  notStarted: UNSTARTED_ISSUE_STATES,
  checking: ['watching'],
} as const
export const WORK_TREND_KEYS = ['running', 'paused', 'notStarted', 'checking'] as const
export type WorkTrendKey = (typeof WORK_TREND_KEYS)[number]

/** The stored states In work counts: a lead has the Issue, running or waiting (`running` and `paused` of the words). */
export const IN_WORK_TREND_STATES = ['working', 'waiting'] as const
/** Every series the trend carries: the four words' and In work, which spans two of them. */
export const TREND_SERIES_KEYS = [...WORK_TREND_KEYS, 'inWork'] as const
export type TrendSeriesKey = (typeof TREND_SERIES_KEYS)[number]

/** Every trend series a stored state is counted in (one of the four, and In work for `working` and `waiting`); none for `closed`. */
export const trendSeriesOfState = (state: string): TrendSeriesKey[] => {
  const word = workTrendOfState(state)
  if (!word) return []
  return (IN_WORK_TREND_STATES as readonly string[]).includes(state) ? [word, 'inWork'] : [word]
}

/** The trend series a stored state is counted in; null for `closed`. */
export const workTrendOfState = (state: string): WorkTrendKey | null =>
  WORK_TREND_KEYS.find((key) => (WORK_TREND_STATES[key] as readonly string[]).includes(state)) ?? null
