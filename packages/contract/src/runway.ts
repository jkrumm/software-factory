import * as z from 'zod'

/**
 * The runway: how long the filed work lasts, per project and in all (`GET /v1/runway`, `factory read runway`). The
 * running, ready and work-blocked Issues, each at its seat tier's median working minutes, over the working minutes the
 * leads delivered a day. A date wait and a wait on the owner are no work: they are listed apart.
 */

/** The windows in days the pace is read over: the two ends of the range. */
export const RUNWAY_PACE_DAYS = [7, 14] as const

/** The UTC days of the shipped series. */
export const RUNWAY_SHIPPED_DAYS = 14

const DAY_MS = 86_400_000
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

const count = z.number().int().min(0)
const days = z.number().min(0)

export const RunwayPace = z.strictObject({
  windowDays: z.number().int().positive(),
  /** the working minutes the leads delivered a day over the window */
  minutesPerDay: z.number().min(0),
  /** the days the queued work lasts at this pace; null: no pace, or the work could not be weighed */
  days: days.nullable(),
  /** when it runs dry at this pace; null with nothing queued or no days */
  dryAt: z.iso.datetime().nullable(),
  /** the UTC weekday of `dryAt` */
  weekday: z.enum(WEEKDAYS).nullable(),
})
export type RunwayPace = z.infer<typeof RunwayPace>

const round = (value: number): number => Math.round(value * 100) / 100

/** The one pace formula: the queued minutes over the minutes delivered a day in the window. */
export function runwayPaceOf(input: {
  now: Date
  /** null: no Issue ran to weigh the queued work by */
  minutes: number | null
  deliveredMinutes: number
  windowDays: number
}): RunwayPace {
  const { minutes, windowDays } = input
  const perDay = input.deliveredMinutes / windowDays
  const lasts = minutes === 0 ? 0 : minutes === null || perDay === 0 ? null : minutes / perDay
  const dry = lasts === null || lasts === 0 ? null : new Date(input.now.getTime() + lasts * DAY_MS)
  return {
    windowDays,
    minutesPerDay: round(perDay),
    days: lasts === null ? null : round(lasts),
    dryAt: dry?.toISOString() ?? null,
    weekday: dry ? (WEEKDAYS[dry.getUTCDay()] ?? null) : null,
  }
}

export const RunwayRange = z.strictObject({
  low: days,
  /** null: one pace delivered nothing, so the range has no upper end */
  high: days.nullable(),
})
export type RunwayRange = z.infer<typeof RunwayRange>

/** The range the paces give; null when none of them gives a number. */
export function runwayRangeOf(paces: readonly Pick<RunwayPace, 'days'>[]): RunwayRange | null {
  const known = paces.flatMap((pace) => (pace.days === null ? [] : [pace.days]))
  if (known.length === 0) return null
  return { low: Math.min(...known), high: known.length < paces.length ? null : Math.max(...known) }
}

/** The whole hours of a range at its slower pace: its low end where it has no high one. */
export const runwayHoursOf = (range: RunwayRange | null): number | null =>
  range === null ? null : Math.round((range.high ?? range.low) * 24)

/** One end of a range: hours under a day, else days with one decimal, whole from ten. */
function end(days: number): { value: string; unit: string } {
  if (days < 1) {
    const hours = Math.round(days * 24)
    return hours === 0 ? { value: 'under 1', unit: 'h' } : { value: String(hours), unit: 'h' }
  }
  const value = String(days < 10 ? Math.round(days * 10) / 10 : Math.round(days))
  return { value, unit: value === '1' ? 'day' : 'days' }
}

/** A range of days in words, the unit said once where both ends share it: "2–3 h", "1.2–2 days", "2 h to 18 days". */
export function runwayRangeWords({ low, high }: RunwayRange): string {
  const from = end(low)
  if (high === null) return `at least ${from.value} ${from.unit}`
  const to = end(high)
  const sameUnit = low < 1 === high < 1
  if (from.value === to.value && sameUnit) return `${to.value} ${to.unit}`
  // "under 1" takes no dash: within one unit the range is "up to" its high end, across two both ends are said
  if (sameUnit)
    return from.value.startsWith('under') ? `up to ${to.value} ${to.unit}` : `${from.value}–${to.value} ${to.unit}`
  return `${from.value} ${from.unit} to ${to.value} ${to.unit}`
}

/** A runway in hours, in days from 72 h: "under 1 h", "14 h", "3 days". */
export function runwayHoursWords(hours: number): string {
  if (hours < 1) return 'under 1 h'
  return hours < 72 ? `${hours} h` : `${Math.round(hours / 24)} days`
}

export const RunwayFigure = z.strictObject({
  /** the working minutes of the running, ready and work-blocked Issues; null: no Issue ran to weigh them by */
  minutes: count.nullable(),
  /** the leads working now */
  running: count,
  ready: count,
  /** Issues behind other work alone */
  blocked: count,
  /** the range of the two paces, in days */
  days: RunwayRange.nullable(),
  /** the whole hours it lasts at the slower pace (the range's low end where it has no high one); null with no `days` */
  hours: count.nullable(),
  paces: z.array(RunwayPace),
  /** Issues shipped per UTC day, oldest first */
  shipped: z.array(z.strictObject({ day: z.iso.date(), count })),
  /** why it reads 0 or no days; null when it reads a range */
  why: z.string().nullable(),
})
export type RunwayFigure = z.infer<typeof RunwayFigure>

export const RunwayProject = RunwayFigure.extend({ project: z.string() })
export type RunwayProject = z.infer<typeof RunwayProject>

/** An Issue or plan row that waits for a date, for the owner or for his switch (his own pause): in no runway. */
export const RunwayDated = z.strictObject({
  project: z.string(),
  /** an Issue's id, or `row:<project>:<key>` */
  ref: z.string(),
  title: z.string(),
  short: z.string(),
  /** plan_start: a row starts on the date; measurement_end: a measuring row is read then; date: any other date */
  kind: z.enum(['plan_start', 'measurement_end', 'date', 'owner', 'switch']),
  /** the ref of the root that holds it */
  by: z.string(),
  /** the date it waits for (an owner gate's: when its default is taken); null when none is set yet */
  date: z.string().nullable(),
  why: z.string(),
})
export type RunwayDated = z.infer<typeof RunwayDated>

export const RunwayModel = z
  .strictObject({
    at: z.iso.datetime(),
    /** false: the queue reasons were not read, so a held Issue may count as ready */
    queueRead: z.boolean(),
    /** the Issues shipped in the 24 hours before `at`, counted as the headline counts them */
    shipped24h: count,
    all: RunwayFigure,
    /** the `owner` entries of `dated` and the distinct roots that hold them: what stands behind his items */
    behindYou: z.strictObject({ issues: count, items: count }),
    projects: z.array(RunwayProject),
    /** by date, the undated last */
    dated: z.array(RunwayDated),
  })
  .meta({ id: 'RunwayModel' })
export type RunwayModel = z.infer<typeof RunwayModel>
