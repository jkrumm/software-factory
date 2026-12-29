/**
 * A time as a sentence says it: in words, in the reader's zone (the browser's in the Console, the host's on the server and
 * in the CLI), never an ISO stamp or a zone's name. `apps/server/test/sentence-times.test.ts` holds every text builder to it.
 */
type Part = 'weekday' | 'day' | 'month' | 'year' | 'hour' | 'minute'

const parts = (at: Date, timeZone: string | undefined): Record<Part, string> => {
  const found = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).formatToParts(at)
  const of = (type: Part): string => found.find((part) => part.type === type)?.value ?? ''
  return {
    weekday: of('weekday'),
    day: of('day'),
    month: of('month'),
    year: of('year'),
    hour: of('hour'),
    minute: of('minute'),
  }
}

export interface WhenOptions {
  /** the instant it is read at: a day of another year than its year says the year */
  now?: Date | undefined
  /** an IANA zone; absent: the zone of the process or the browser */
  timeZone?: string | undefined
}

/** What `whenWords` writes, for the one reader that takes a time out of a sentence again (`read/yours.ts`). */
export const WHEN_PATTERN = String.raw`(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)(?: \d{4})?, \d\d:\d\d`

/** `Wed 30 Dec`. A date without a time names a day, not an instant: it is that day in every zone. */
export function dayWords(at: Date | string, options: WhenOptions = {}): string {
  const dateOnly = typeof at === 'string' && /^\d{4}-\d\d-\d\d$/.test(at)
  const { now, timeZone }: WhenOptions = dateOnly ? { ...options, timeZone: 'UTC' } : options
  const of = parts(new Date(at), timeZone)
  const thisYear = parts(now ?? new Date(), timeZone).year
  return `${of.weekday} ${of.day} ${of.month}${of.year === thisYear ? '' : ` ${of.year}`}`
}

/** `Wed 30 Dec, 00:51`. */
export function whenWords(at: Date | string, options: WhenOptions = {}): string {
  const of = parts(new Date(at), options.timeZone)
  return `${dayWords(at, options)}, ${of.hour}:${of.minute}`
}
