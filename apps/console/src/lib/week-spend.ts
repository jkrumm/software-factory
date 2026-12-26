import type { SubscriptionWeek, WeekSpendModel } from '@software-factory/contract'
import { format } from './format.ts'

// Where the subscription week went (`GET /v1/week-spend`): a week is each account's own weekly window, and the longer
// period is the last four full ones, each counting the same.

export const SPEND_PERIODS = ['week', 'month'] as const
export type SpendPeriod = (typeof SPEND_PERIODS)[number]
export const PERIOD_LABELS: Readonly<Record<SpendPeriod, string>> = { week: 'Last week', month: 'Last 4 weeks' }
/** The full weeks the page reads; both periods come from one answer. */
export const SPEND_WEEKS = 4

/** Under this many changes a seat shows counts and no shares. */
export const SHARES_FROM = 30

const PART_LABELS = {
  built: 'Building',
  upkeep: 'Upkeep',
  reviews: 'Reviews',
  'his own sittings': 'Your sittings',
  helpers: 'Helpers',
  'not known': 'Not known',
  unused: 'Expired unused',
} as const
export type PartKey = keyof typeof PART_LABELS

export interface SpendPart {
  key: PartKey
  label: string
  percent: number
}

export interface ProductRow {
  name: string
  percent: number
  ships: number
  /** percent of a week one ship took; null with no ship */
  perShip: number | null
}

/** A product under this share of a week is one of the folded rest. */
const ROW_FROM = 1

export interface SeatRow {
  seat: string
  changes: number
  /** changes one percent of a week bought; null under `SHARES_FROM` */
  perPercent: number | null
  /** share that passed the first check, and share another fix followed within 72 hours; null under `SHARES_FROM` */
  firstPassed: number | null
  fixedAgain: number | null
}

export interface Spend {
  parts: SpendPart[]
  products: ProductRow[]
  seats: SeatRow[]
  offers: string[]
  /** which days the bar speaks of: each account's own weeks */
  days: string | null
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)

/** `total` is the percent of all `weeks` together: the row shows one week's share and what one ship took of it. */
const productRow = (
  name: string,
  { total, ships, weeks }: { total: number; ships: number; weeks: number },
): ProductRow => ({ name, percent: total / weeks, ships, perShip: ships === 0 ? null : total / ships })

function productRows(weeks: readonly SubscriptionWeek[]): ProductRow[] {
  const products = weeks.flatMap((week) => week.byProduct)
  const totals = [...new Set(products.map((product) => product.key))].map((key) => {
    const mine = products.filter((product) => product.key === key)
    return { key, total: sum(mine.map((p) => p.percent)), ships: sum(mine.map((p) => p.ships)), weeks: weeks.length }
  })
  const small = totals.filter((one) => one.key !== 'not known' && one.total / weeks.length < ROW_FROM)
  const rows = totals
    .filter((one) => !small.includes(one))
    .map((one) =>
      one.key === 'not known'
        ? { ...productRow('Not known', one), perShip: null }
        : productRow(one.key === 'work-repo' ? 'Work' : one.key, one),
    )
    .sort((a, b) => b.percent - a.percent)
  if (small.length === 0) return rows
  const rest = { total: sum(small.map((p) => p.total)), ships: sum(small.map((p) => p.ships)), weeks: weeks.length }
  return [...rows, productRow(`${small.length} smaller`, rest)]
}

function seatRows(weeks: readonly SubscriptionWeek[]): SeatRow[] {
  const names = new Set(weeks.flatMap((week) => week.seats.map((seat) => seat.seat)))
  return [...names]
    .map((name) => {
      const mine = weeks.flatMap((week) => week.seats.filter((seat) => seat.seat === name))
      const changes = sum(mine.map((seat) => seat.changes))
      const enough = changes >= SHARES_FROM
      // each week's median counts as often as its changes: the period's typical change
      const percent = sum(mine.map((seat) => seat.medianPercent * seat.changes)) / changes
      const share = (part: number, of: number) => (enough && of > 0 ? (part / of) * 100 : null)
      return {
        seat: name.charAt(0).toUpperCase() + name.slice(1),
        changes,
        perPercent: enough && percent > 0 ? 1 / percent : null,
        firstPassed: share(sum(mine.map((s) => s.firstPassed)), sum(mine.map((s) => s.firstWatched))),
        fixedAgain: share(sum(mine.map((s) => s.fixedAgain)), sum(mine.map((s) => s.fixedDue))),
      }
    })
    .filter((row) => row.changes > 0)
    .sort((a, b) => b.changes - a.changes)
}

function daysWords(weeks: readonly SubscriptionWeek[]): string | null {
  const accounts = weeks.flatMap((week) => week.accounts)
  if (accounts.length === 0) return null
  const day = (at: number) => format.date(new Date(at), 'day')
  const from = Math.min(...accounts.map((a) => Date.parse(a.from)))
  const to = Math.max(...accounts.map((a) => Date.parse(a.to)))
  return `${day(from)} to ${day(to)}, each account by its own week.`
}

/** The full weeks of a period folded into one; null when the answer holds none. */
export function spendOf(model: WeekSpendModel, period: SpendPeriod): Spend | null {
  const weeks = model.weeks.filter((week) => !week.running && week.back <= (period === 'week' ? 1 : SPEND_WEEKS))
  if (weeks.length === 0) return null
  const parts = (Object.keys(PART_LABELS) as PartKey[]).map((key) => ({
    key,
    label: PART_LABELS[key],
    percent:
      sum(
        weeks.map((week) =>
          key === 'unused' ? (week.unusedPercent ?? 0) : (week.byKind.find((k) => k.key === key)?.percent ?? 0),
        ),
      ) / weeks.length,
  }))
  return {
    parts: parts.filter((part) => part.percent >= 0.5),
    products: productRows(weeks),
    seats: seatRows(weeks),
    offers: [...new Set(weeks.flatMap((week) => week.offers))],
    days: daysWords(weeks),
  }
}

/** Why there are no figures, and since when. */
export const unknownWords = (since: string | null, now: Date): string => {
  if (since === null) return 'Not known. The usage records do not answer.'
  const at = new Date(since)
  const today = format.date(at, 'day') === format.date(now, 'day')
  const when = today
    ? format.time(at, { hour: '2-digit', minute: '2-digit' })
    : format.date(at, 'day', { weekday: 'long' })
  return `Not known since ${when}. The usage records do not answer.`
}
