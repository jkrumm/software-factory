import type { NowUndertaking, NowWeek } from '@software-factory/contract'
import { format } from './format.ts'
import { GROUP_LINE } from './plan-roadmap.ts'

/**
 * "The week" as the page draws it, from `undertakings` of `GET /v1/now`: each bar's place on the days of the stretch and its
 * words. The page adds nothing up: every count is the read's.
 */

/** The axis runs this share of the stretch past now: where what is still to come has its open side. */
const AHEAD = 1 / 6
/** A bar this narrow is still seen and pointed at, in percent of the axis. */
const LEAST = 1.5
/** The day labels the axis has room for. */
const TICKS = 6

const count = (n: number): string => format.number(n)
const clamp = (value: number): number => Math.min(100, Math.max(0, value))

/** A stretch of the axis in percent from its left end. */
export interface Span {
  left: number
  width: number
}

export interface WeekRow {
  /** the roadmap's id of the plan or group, as the plan panel takes it */
  id: string
  name: string
  steps: string
  shipped: string
  closing: string | null
  built: Span
  /** what is still to come, with an open right side; null once over */
  ahead: Span | null
}

export interface WeekView {
  /** "212 shipped": the rows and the rest add up to it */
  total: string
  /** the stretch the total is of: "All since Sat 19 Dec" */
  since: string
  /** the stretch the list of what shipped is read by */
  counted: { from: string; to: string }
  ticks: { at: number; words: string }[]
  /** where now stands on the axis */
  now: number
  rows: WeekRow[]
  /** what is no row of its own; with the rows they add up to the summary */
  rest: { key: string; words: string; shipped: string }[]
}

function rowOf(one: NowUndertaking, at: (iso: string) => number, now: number): WeekRow {
  const left = Math.min(at(one.from), now - LEAST)
  const right = one.overAt === null ? now : at(one.overAt)
  return {
    id: one.group ? `${GROUP_LINE}${one.id}` : one.id,
    name: one.name,
    steps: `${count(one.built)} of ${count(one.total)} ${one.total === 1 ? 'step' : 'steps'}`,
    shipped: `${count(one.shipped)} shipped`,
    closing: one.closing,
    built: { left: Math.max(0, left), width: Math.max(LEAST, right - Math.max(0, left)) },
    ahead: one.overAt === null ? { left: now, width: 100 - now } : null,
  }
}

export function weekView(week: NowWeek): WeekView {
  const from = Date.parse(week.from)
  const to = Date.parse(week.to)
  const length = (to - from) * (1 + AHEAD)
  const at = (iso: string): number => clamp(((Date.parse(iso) - from) / length) * 100)
  const nowAt = at(week.to)
  const days: number[] = []
  const first = new Date(from)
  first.setHours(24, 0, 0, 0)
  // by calendar day: a day of a clock change is not 24 hours
  for (const day = first; day.getTime() <= to + (to - from) * AHEAD; day.setDate(day.getDate() + 1))
    days.push(day.getTime())
  const every = Math.max(1, Math.ceil(days.length / TICKS))
  const rest = [
    ...(week.more
      ? [
          {
            key: 'more',
            words: `${count(week.more.count)} more ${week.more.count === 1 ? 'undertaking' : 'undertakings'}`,
            shipped: week.more.shipped,
          },
        ]
      : []),
    ...(week.upkeep > 0 ? [{ key: 'upkeep', words: 'Upkeep', shipped: week.upkeep }] : []),
    ...(week.work > 0 ? [{ key: 'work', words: 'Work repos', shipped: week.work }] : []),
  ]
  return {
    total: `${count(week.shipped)} shipped`,
    since: `All since ${format.date(from, 'day', { weekday: 'short' })}`,
    counted: { from: week.from, to: week.to },
    ticks: days
      .filter((_, i) => i % every === 0)
      .map((day) => ({ at: clamp(((day - from) / length) * 100), words: format.date(day, 'day', {}) }))
      // a label under "now" or past the end would lie over another or be cut
      .filter((tick) => tick.at <= 92 && Math.abs(tick.at - nowAt) > 8),
    now: nowAt,
    rows: week.undertakings.map((one) => rowOf(one, at, nowAt)),
    rest: rest.map((one) => ({ ...one, shipped: `${count(one.shipped)} shipped` })),
  }
}
