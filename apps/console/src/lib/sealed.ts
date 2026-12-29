import { heldByStream } from './stream-health.ts'
import { format } from './format.ts'

/**
 * A figure together with when it was read. The value is sealed: only the part wrapper (`components/overview/part.tsx`) opens
 * it, so no component of a room can draw a number without saying how old it is (`test/rooms-parts.test.ts` holds the import).
 */

const VALUE: unique symbol = Symbol('sealed value')

/** `old`: shown grey with its time; `failed`: there is no figure, a dash stands for it. */
export type ReadingState = 'loading' | 'live' | 'old' | 'failed'

export interface Reading<T> {
  readonly state: ReadingState
  /** ISO time; null: never read */
  readonly readAt: string | null
  readonly [VALUE]: T | null
}

/** Without the stream a page reads at least once a minute; a figure that missed two reads and a grace is old. */
const OLD_AFTER_MS = 150_000

export const LOADING: Reading<never> = { state: 'loading', readAt: null, [VALUE]: null }
export const FAILED: Reading<never> = { state: 'failed', readAt: null, [VALUE]: null }

/**
 * Old by its age. While the stream holds the answer it came in (`answeredAt`) current, a figure is as old as it was when
 * that answer was made: no change means nothing to read again.
 */
export function isOld(readAt: string, now: number, after = OLD_AFTER_MS, answeredAt = readAt): boolean {
  const answered = Date.parse(answeredAt)
  return (heldByStream(answered, now) ? answered : now) - Date.parse(readAt) > after
}

/** Seals a value read at `readAt`. No value or no time is a failed reading, whatever `old` says. */
export function seal<T>(value: T | null, read: { at: string | null; old: boolean }): Reading<T> {
  if (value === null || read.at === null) return FAILED
  return { state: read.old ? 'old' : 'live', readAt: read.at, [VALUE]: value }
}

/** The part wrapper's alone. */
export const open = <T>(reading: Reading<T>): T | null => reading[VALUE]

/** One reading out of two: as bad as the worse, as old as the older. */
export function join<A, B, T>(a: Reading<A>, b: Reading<B>, with_: (a: A, b: B) => T): Reading<T> {
  const [left, right] = [a[VALUE], b[VALUE]]
  if (left === null || right === null || a.readAt === null || b.readAt === null)
    return a.state === 'loading' || b.state === 'loading' ? LOADING : FAILED
  return seal(with_(left, right), {
    at: Date.parse(a.readAt) <= Date.parse(b.readAt) ? a.readAt : b.readAt,
    old: a.state === 'old' || b.state === 'old',
  })
}

/** `join` with a reading the value can do without: one that failed is passed as null. */
export function joinSpare<A, B, T>(a: Reading<A>, spare: Reading<B>, with_: (a: A, b: B | null) => T): Reading<T> {
  return spare.state === 'failed' ? join(a, a, (left) => with_(left, null)) : join(a, spare, with_)
}

/** A reading of an answer that is read whole: the query's data, `at` in the answer itself. */
export function readingOf<D, T>(
  query: { data: D | undefined; isError: boolean },
  now: number,
  read: (data: D) => { at: string; value: T | null },
  after = OLD_AFTER_MS,
): Reading<T> {
  if (query.data === undefined) return query.isError ? FAILED : LOADING
  const { at, value } = read(query.data)
  return seal(value, { at, old: isOld(at, now, after) })
}

export const hhmm = (at: Date | number): string => format.time(at, { hour: '2-digit', minute: '2-digit' })

/** A tick of a time axis: the hour within a day, a midnight and a longer window by the day. */
export const tickWords = (at: Date, bucket: 'hour' | '3h' | 'day'): string =>
  bucket === 'hour' && at.getHours() !== 0
    ? hhmm(at)
    : format.date(at, 'day', bucket === 'day' ? { timeZone: 'UTC' } : {})

/** A time as short as today allows: "14:10", else "Fri 25 Dec, 14:10". */
export function timeWords(at: string, now: number): string {
  const date = new Date(at)
  const day = (d: Date | number) => format.date(d, 'day', { weekday: 'short' })
  return day(date) === day(now) ? hhmm(date) : `${day(date)}, ${hhmm(date)}`
}

export const readWords = (at: string, now: number): string => `read ${timeWords(at, now)}`
