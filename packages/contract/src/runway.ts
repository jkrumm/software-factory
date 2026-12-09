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
  paces: z.array(RunwayPace),
  /** Issues shipped per UTC day, oldest first */
  shipped: z.array(z.strictObject({ day: z.iso.date(), count })),
  /** why it reads 0 or no days; null when it reads a range */
  why: z.string().nullable(),
})
export type RunwayFigure = z.infer<typeof RunwayFigure>

export const RunwayProject = RunwayFigure.extend({ project: z.string() })
export type RunwayProject = z.infer<typeof RunwayProject>

/** An Issue or plan row that waits for a date or for the owner: in no runway. */
export const RunwayLater = z.strictObject({
  project: z.string(),
  /** an Issue's id, or `row:<project>:<key>` */
  ref: z.string(),
  title: z.string(),
  kind: z.enum(['date', 'owner']),
  /** the date it waits for (an owner gate's: when its default is taken); null when none is set yet */
  date: z.string().nullable(),
  why: z.string(),
})
export type RunwayLater = z.infer<typeof RunwayLater>

export const RunwayModel = z
  .strictObject({
    at: z.iso.datetime(),
    /** false: the queue reasons were not read, so a held Issue may count as ready */
    queueRead: z.boolean(),
    all: RunwayFigure,
    projects: z.array(RunwayProject),
    /** by date, the undated last */
    later: z.array(RunwayLater),
  })
  .meta({ id: 'RunwayModel' })
export type RunwayModel = z.infer<typeof RunwayModel>
