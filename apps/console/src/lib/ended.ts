import type { EndedRow } from '@software-factory/contract'
import { ageShort } from './age.ts'
import { format } from './format.ts'

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000

/** Today is since local midnight. */
const midnight = (now: number): number => new Date(now).setHours(0, 0, 0, 0)

export type EndedDay = 'Today' | 'Yesterday'

export const endedDay = (endedAt: string, now: number): EndedDay =>
  Date.parse(endedAt) >= midnight(now) ? 'Today' : 'Yesterday'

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
