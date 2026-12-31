import type { EndedDaysModel, EndedRow } from '@software-factory/contract'
import { ageShort } from './age.ts'
import { format } from './format.ts'

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000

/** Today is since local midnight. */
const midnight = (now: number): number => new Date(now).setHours(0, 0, 0, 0)

const pad = (n: number): string => String(n).padStart(2, '0')

/** The reader's calendar day, `YYYY-MM-DD`, as the server keys its days in his zone. */
const dayKey = (at: Date): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`

/** What a day's group is called: Today, Yesterday, else its date. */
export function endedDay(endedAt: string, now: number): string {
  const at = Date.parse(endedAt)
  if (at >= midnight(now)) return 'Today'
  // the day before, by the calendar: a day is not always 24 hours
  if (at >= new Date(midnight(now)).setDate(new Date(now).getDate() - 1)) return 'Yesterday'
  return format.date(new Date(at), 'day', { weekday: 'short' })
}

/**
 * What stands beside a day and the table's own count of its rows: how many the day really has while not all are
 * loaded, and how many of them were dropped.
 */
export function endedDaySummary(days: EndedDaysModel['days'], endedAt: string, loaded: number): string | null {
  const day = days.find((one) => one.day === dayKey(new Date(endedAt)))
  if (!day) return null
  const said = [loaded < day.ended ? `of ${day.ended}` : '', day.dropped > 0 ? `${day.dropped} dropped` : '']
  return said.filter(Boolean).join(', ') || null
}

export interface EndedAsk {
  outcome: '' | 'shipped' | 'dropped'
  product: string
  q: string
}

/** The query string of one page of the 30 days. */
export function endedSearch(ask: EndedAsk, cursor: string, zone: string): string {
  const search = new URLSearchParams({ zone })
  if (ask.outcome) search.set('outcome', ask.outcome)
  if (ask.product) search.set('product', ask.product)
  if (ask.q) search.set('q', ask.q)
  if (cursor) search.set('cursor', cursor)
  return search.toString()
}

export const endedToday = (rows: readonly EndedRow[], now: number): number =>
  rows.filter((row) => endedDay(row.endedAt, now) === 'Today').length

/** The head of the Ended page: the day in a sentence, the 24 hours under it (null when none: the empty table says it). */
export function endedWords(rows: readonly EndedRow[], now: number): { sentence: string; fact: string | null } {
  const today = endedToday(rows, now)
  const sentence = today === 0 ? 'No agent ended today' : `${today} ${today === 1 ? 'agent' : 'agents'} ended today`
  const dropped = rows.filter((row) => row.outcome === 'dropped').length
  const fact =
    rows.length === 0 ? null : `${rows.length} in 24 hours: ${rows.length - dropped} shipped, ${dropped} dropped`
  return { sentence, fact }
}

/** What an agent worked: minutes under an hour, else hours with their minutes. */
export function workedWords(ms: number): string {
  if (ms < HOUR_MS) return ageShort(ms)
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS)
  return `${Math.floor(ms / HOUR_MS)} h${minutes === 0 ? '' : ` ${minutes} min`}`
}

/** The clock time of the end; the row's group says its day. */
export const endedTime = (at: Date): string => format.time(at, { hour: '2-digit', minute: '2-digit', hour12: false })
