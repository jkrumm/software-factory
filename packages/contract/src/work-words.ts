import * as z from 'zod'
import { REASON_COUNTS, REASONS, reasonOf } from './reasons.ts'
import { UNSTARTED_ISSUE_STATES } from './vocab.ts'

/** What `reasonOf` needs of an Issue: its stored state, its wait while it waits, its queue reason while it is queued. */
export interface WorkInput {
  state: string
  /** the wait of a `waiting` Issue */
  waitReason?: string | null
  /** the kind of the queue reason of a `queued` Issue; null or absent: nothing keeps it out */
  queueKind?: string | null
}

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
 * The counts of a set of open Issues (`docs/language.md` "Where work stands"). Three counts add up to the Issues, each with
 * its reasons: `notStarted`, `inWork` and `checking`; `running` is the share of `inWork` a lead works on now, and `reasons`
 * is a number per reason word (`REASON_WORDS`) that adds up to `notStarted` plus `inWork`. A reason word can span both counts
 * ("on you" is a Decision's wait and a Spec's), so a screen shows a word beside its count, never files it under one.
 */
export const WorkCounts = z
  .strictObject({
    /** before a lead has it */
    notStarted: z.number().int().min(0),
    /** a lead has it, running or waiting */
    inWork: z.number().int().min(0),
    /** the Issues of `notStarted` and `inWork` by the reason they stand where they do, per reason word */
    reasons: z.record(z.string(), z.number().int().min(0)),
    /** the share of `inWork` a lead works on now: the Issues in the `working` state */
    running: z.number().int().min(0),
    /** shipped, its check pending */
    checking: z.number().int().min(0),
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
  checking: 0,
})

/** Adds one open Issue to `counts` in place: its count, its reason word and, when a lead works on it now, the running share; a closed one is part of none. */
export function addIssue(counts: WorkCounts, input: WorkInput): void {
  const row = reasonOf(input)
  if (!row) return
  counts[row.count]++
  if (row.kind === 'working') counts.running++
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

/** The counts of a set of Issues; the open Issues are their sum (`openOfCounts`). */
export function workCountsOf(issues: Iterable<WorkInput>): WorkCounts {
  const counts = emptyWorkCounts()
  for (const issue of issues) addIssue(counts, issue)
  return counts
}

/** Two counts added: a project's counts into the factory's, or the hidden work projects into one. */
export function sumWorkCounts(a: WorkCounts, b: WorkCounts): WorkCounts {
  const sum = emptyWorkCounts()
  sum.notStarted = a.notStarted + b.notStarted
  sum.inWork = a.inWork + b.inWork
  sum.running = a.running + b.running
  sum.checking = a.checking + b.checking
  for (const word of new Set([...Object.keys(a.reasons), ...Object.keys(b.reasons)]))
    sum.reasons[word] = (a.reasons[word] ?? 0) + (b.reasons[word] ?? 0)
  return sum
}

/** The open Issues the three counts hold: Not started + In work + Checking. */
export const openOfCounts = (counts: Pick<WorkCounts, 'notStarted' | 'inWork' | 'checking'>): number =>
  counts.notStarted + counts.inWork + counts.checking

/** The stored states each count takes in (the trend is by state: `queued` and `settling` are both Not started, so it shows their sum). */
export const WORK_TREND_STATES = {
  running: ['working'],
  notStarted: UNSTARTED_ISSUE_STATES,
  checking: ['watching'],
} as const
export const WORK_TREND_KEYS = ['running', 'notStarted', 'checking'] as const
export type WorkTrendKey = (typeof WORK_TREND_KEYS)[number]

/** The stored states In work counts: a lead has the Issue, running or waiting. */
export const IN_WORK_TREND_STATES = ['working', 'waiting'] as const
/** The stored states of the Pulse's Waiting: a lead has the Issue and it waits. */
export const WAITING_TREND_STATES = ['waiting'] as const
/** The stored states of a lead that has the Issue and works on it, the watch of its ship included: the Pulse's At work and Proving. */
export const WITH_LEAD_TREND_STATES = ['working', 'watching'] as const
/**
 * Every series the trend carries: Running, Not started and Checking, In work, which spans Running and the waits, Waiting,
 * the waits alone, and `withLead`, Running and Checking together.
 */
export const TREND_SERIES_KEYS = [...WORK_TREND_KEYS, 'inWork', 'waiting', 'withLead'] as const
export type TrendSeriesKey = (typeof TREND_SERIES_KEYS)[number]

/** Every trend series a stored state is counted in (`working` is in Running and In work, `waiting` in Waiting and In work); none for `closed`. */
export const trendSeriesOfState = (state: string): TrendSeriesKey[] => {
  const word = workTrendOfState(state)
  const series: TrendSeriesKey[] = word ? [word] : []
  if ((IN_WORK_TREND_STATES as readonly string[]).includes(state)) series.push('inWork')
  if ((WAITING_TREND_STATES as readonly string[]).includes(state)) series.push('waiting')
  if ((WITH_LEAD_TREND_STATES as readonly string[]).includes(state)) series.push('withLead')
  return series
}

/** The trend series of the three counts a stored state is in; null for `closed` and `waiting`, which only In work and Waiting count. */
export const workTrendOfState = (state: string): WorkTrendKey | null =>
  WORK_TREND_KEYS.find((key) => (WORK_TREND_STATES[key] as readonly string[]).includes(state)) ?? null
