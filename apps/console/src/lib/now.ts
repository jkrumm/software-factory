import {
  type HostHistoryModel,
  LIMIT_NOW_STALE_MS,
  type MachineEntry,
  type MachinesModel,
  type YoursModel,
  NOW_WINDOWS,
  type NowLimit,
  type NowModel,
  type NowPart,
  type NowWindow,
} from '@software-factory/contract'
import { AROUND } from './changes.ts'
import { format } from './format.ts'
import { machineWords } from './machines.ts'
import { productsReading, type ProductsTable } from './now-products.ts'
import { FAILED, hhmm, isOld, join, LOADING, type Reading, seal, timeWords } from './sealed.ts'

// The Overview's words and figures as pure functions over its reads (`GET /v1/now`, `/v1/machines`, `/v1/host`,
// `/v1/yours`). Every figure leaves here as a sealed `Reading`; nothing here fetches or draws.

const count = (n: number): string => format.number(n)

const WINDOW_WORDS = { '24h': '24 hours', '7d': '7 days', '30d': '30 days' } as const satisfies Record<
  NowWindow,
  string
>

/** The window an address names, before the router has read it. */
export const bootWindow = (search: string): NowWindow => {
  const asked = new URLSearchParams(search).get('window')
  return NOW_WINDOWS.find((window) => window === asked) ?? '24h'
}

// -- the largest words ----------------------------------------------------------------------------------------------------

export interface Headline {
  title: string
  /** one line under it; null: there is nothing to prove */
  proof: string | null
}

/** The kinds "Held back by" does not fit: nothing holds the factory, or nobody knows what does. */
const OWN_TITLE: Partial<Record<string, string>> = {
  idle: 'Nothing holds it back',
  other: 'No single limit holds it back',
  unknown: 'What holds it back is not known',
}

const one = (words: string): string => words.replace(/^(land|Issue|place)s\b/, '$1')

function proofWords({ words, value, unit }: NowLimit['proof'][number]): string {
  if (unit === 'min') return words.startsWith('since') ? `${count(value)} min ${words}` : `${words} ${count(value)} min`
  return `${count(value)} ${value === 1 ? one(words) : words}`
}

/** The proof in one line: since when this is the limit, then what is counted before how often it was looked at. */
export function limitHeadline(limit: NowLimit, now: number): Headline {
  const counted = limit.proof.filter((line) => line.unit !== 'looks')
  const facts = (counted.length > 0 ? counted : limit.proof).map(proofWords).slice(0, 2)
  const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`
  // a sentence of its own: behind the facts it reads as when the oldest began to wait
  const since = limit.kind === 'unknown' ? [] : [`Since ${timeWords(limit.since, now)}`]
  const line = [...since, ...(facts.length > 0 ? [sentence(facts.join(', '))] : [])].join('. ')
  return {
    title: OWN_TITLE[limit.kind] ?? `Held back by ${limit.words}`,
    proof: line === '' ? null : line,
  }
}

// -- the counts and the clock -----------------------------------------------------------------------------------------------

const HOUR_MS = 3_600_000
const BUCKET_MS = { hour: HOUR_MS, '3h': 3 * HOUR_MS, day: 24 * HOUR_MS } as const satisfies Record<
  NowModel['bucket'],
  number
>

export interface ClockPoint {
  /** the bucket's start as the address keeps it: `2026-12-26T09:00Z` */
  key: string
  /** the middle of what was read of the bucket */
  at: Date
  from: Date
  to: Date
  shipped: number
  atWork: number
  queued: number
  /** its hours are not over */
  running: boolean
}

export interface Clock {
  window: NowWindow
  bucket: NowModel['bucket']
  points: ClockPoint[]
  start: Date
  /** the end of the bucket the present is in */
  end: Date
  readAt: Date
  /** the kind that holds the factory back this minute; null: not named */
  limit: string | null
}

const bucketKey = (ms: number, bucket: NowModel['bucket']): string => {
  const size = BUCKET_MS[bucket]
  return `${new Date(Math.floor(ms / size) * size).toISOString().slice(0, 16)}Z`
}

export function clockOf(model: NowModel, now: number): Clock | null {
  const [first] = model.buckets
  const readAt = model.parts.clock.readAt
  if (!first || readAt === null) return null
  const size = BUCKET_MS[model.bucket]
  const floor = (ms: number) => Math.floor(ms / size) * size
  return {
    window: model.window,
    bucket: model.bucket,
    points: model.buckets.map((b) => {
      const from = floor(Date.parse(b.from))
      const to = b.running ? Math.max(from, Date.parse(readAt)) : from + size
      return {
        key: bucketKey(from, model.bucket),
        at: new Date((from + to) / 2),
        from: new Date(from),
        to: new Date(from + size),
        shipped: b.shipped,
        atWork: b.atWork,
        queued: b.queued,
        running: b.running,
      }
    }),
    start: new Date(floor(Date.parse(first.from))),
    end: new Date(floor(Math.max(now, Date.parse(readAt))) + size),
    readAt: new Date(readAt),
    limit: model.limit?.kind ?? null,
  }
}

/** A bucket's name: "Sat 09:00 to 10:00", "Sat 26 Dec". */
export function bucketName(point: Pick<ClockPoint, 'from' | 'to'>, bucket: NowModel['bucket']): string {
  if (bucket === 'day') return format.date(point.from, 'day', { weekday: 'short', timeZone: 'UTC' })
  return `${format.date(point.from, 'weekday')} ${hhmm(point.from)} to ${hhmm(point.to)}`
}

/** The stretch of a clock from six hours before `at` to twelve after; null: the clock holds none of it. */
export function aroundClock(clock: Clock, at: string): Clock | null {
  const time = Date.parse(at)
  const points = clock.points.filter(
    (point) => point.to.getTime() > time - AROUND.before && point.from.getTime() < time + AROUND.after,
  )
  const [first] = points
  const last = points.at(-1)
  return first && last ? { ...clock, points, start: first.from, end: last.to } : null
}

/** The hour that starts at `hour`: "Sat 09:00 to 10:00". */
export const hourName = (hour: string): string =>
  bucketName({ from: new Date(hour), to: new Date(Date.parse(hour) + HOUR_MS) }, 'hour')

export const mean = (value: number): string => format.number(value, { maximumFractionDigits: 0 })

/** The bucket an address names, on this clock; null: it names none of this window. */
export function pointAt(clock: Clock, at: string): ClockPoint | null {
  const ms = Date.parse(at)
  if (Number.isNaN(ms)) return null
  return clock.points.find((point) => point.key === bucketKey(ms, clock.bucket)) ?? null
}

export const pointWords = (point: ClockPoint): string =>
  `${count(point.shipped)} shipped, on average ${mean(point.atWork)} at work and ${mean(point.queued)} queued`

/** The line under the clock: the bucket the address keeps open, else the one that still runs. */
export function clockLine(clock: Clock, at: string): string {
  if (at === '') {
    const last = clock.points.at(-1)
    return last ? `${bucketName(last, clock.bucket)}${last.running ? ' so far' : ''}: ${pointWords(last)}` : ''
  }
  const point = pointAt(clock, at)
  if (point) return `${bucketName(point, clock.bucket)}${point.running ? ' so far' : ''}: ${pointWords(point)}`
  return `The linked hour is not in the last ${WINDOW_WORDS[clock.window]}`
}

/**
 * The times the axis names: every sixth hour of a day, every second midnight of a week, every seventh day of a month. A
 * midnight carries its date (`tickWords`), so the two ends of a day never read the same.
 */
export function clockTicks({ start, end, bucket }: Pick<Clock, 'start' | 'end' | 'bucket'>): Date[] {
  const ticks: Date[] = []
  for (let ms = Math.ceil(start.getTime() / HOUR_MS) * HOUR_MS; ms < end.getTime(); ms += HOUR_MS) {
    const at = new Date(ms)
    // a day's bucket is a UTC day, the hours are his own
    const hour = bucket === 'day' ? at.getUTCHours() : at.getHours()
    if (hour % (bucket === 'hour' ? 6 : 24) === 0) ticks.push(at)
  }
  // counted from the end, so the newest day is always named
  const step = { hour: 1, '3h': 2, day: 7 }[bucket]
  return ticks.filter((_, i) => (ticks.length - 1 - i) % step === 0)
}

/** The ticks of a count from zero: round steps, three to five of them, the last at or over the most. */
export function scaleTicks(most: number): number[] {
  const least = Math.max(1, most / 4)
  const power = 10 ** Math.floor(Math.log10(least))
  const step = ([1, 2, 3, 4, 5, 6, 8].find((round) => round * power >= least) ?? 10) * power
  return Array.from({ length: Math.max(1, Math.ceil(most / step)) + 1 }, (_, i) => i * step)
}

export interface Stroke {
  x1: Date
  y1: number
  x2: Date
  y2: number
}

/**
 * The hatching of the stretch nobody read, as strokes in the chart's own values: 45 degrees on screen, cut at the stretch's
 * edges. `top` is the y value at the plot's upper edge.
 */
export function hatch(
  stretch: { from: Date; to: Date },
  plot: { start: Date; end: Date; width: number; height: number; top: number },
): Stroke[] {
  const GAP = 8
  const perMs = plot.width / (plot.end.getTime() - plot.start.getTime())
  const left = Math.max(0, (stretch.from.getTime() - plot.start.getTime()) * perMs)
  const right = Math.min(plot.width, (stretch.to.getTime() - plot.start.getTime()) * perMs)
  const strokes: Stroke[] = []
  if (!(right > left) || plot.height <= 0) return strokes
  const at = (px: number) => new Date(plot.start.getTime() + px / perMs)
  const value = (up: number) => (up / plot.height) * plot.top
  // a stroke starts on the lower edge at `foot` and climbs to the right
  for (let foot = left - plot.height; foot < right; foot += GAP) {
    const from = Math.max(foot, left)
    const to = Math.min(foot + plot.height, right)
    if (to > from) strokes.push({ x1: at(from), y1: value(from - foot), x2: at(to), y2: value(to - foot) })
  }
  return strokes
}

export interface NowReadings {
  /** when the page was read */
  page: Reading<true>
  headline: Reading<Headline>
  queued: Reading<string>
  split: Reading<{ canStart: string; cannotYet: string }>
  atWork: Reading<string>
  proving: Reading<string>
  /** at work on average over the window, what the figure now stands against */
  usual: Reading<string>
  shipped: Reading<string>
  /** the window `shipped` counts */
  shippedIn: Reading<string>
  clock: Reading<Clock>
  products: Reading<ProductsTable>
}

const every = (reading: Reading<never>): NowReadings => ({
  page: reading,
  headline: reading,
  queued: reading,
  split: reading,
  atWork: reading,
  proving: reading,
  usual: reading,
  shipped: reading,
  shippedIn: reading,
  clock: reading,
  products: reading,
})

/** The mean of the buckets, each by its length; null: no time was read. */
function usualAtWork(buckets: NowModel['buckets']): string | null {
  const lengths = buckets.map((b) => Date.parse(b.to) - Date.parse(b.from))
  const whole = lengths.reduce((sum, ms) => sum + ms, 0)
  if (whole <= 0) return null
  return count(Math.round(buckets.reduce((sum, b, i) => sum + b.atWork * (lengths[i] ?? 0), 0) / whole))
}

const words = (n: number | null): string | null => (n === null ? null : count(n))

/** The Overview's figures, each with the reading it came from: a part that failed or grew old takes only its own along. */
export function nowReadings(query: { data: NowModel | undefined; isError: boolean }, now: number): NowReadings {
  const model = query.data
  if (model === undefined) return every(query.isError ? FAILED : LOADING)
  const { counts, parts, limit } = model
  const of = <T>(part: NowPart, value: T | null): Reading<T> =>
    seal(part.state === 'failed' ? null : value, {
      at: part.readAt,
      old: part.state === 'old' || (part.readAt !== null && isOld(part.readAt, now)),
    })
  const dayAgo = parts.clock.readAt === null ? null : Date.parse(parts.clock.readAt) - 24 * HOUR_MS
  const headline = limit
    ? seal(limitHeadline(limit, now), {
        at: limit.readAt,
        // a look is taken every few minutes, so its own time is judged by the server's rule for it
        old: isOld(model.at, now) || isOld(limit.readAt, now, LIMIT_NOW_STALE_MS),
      })
    : join(of(parts.clock, counts.shipped24h), of(parts.work, counts.atWork), (shipped, atWork): Headline => ({
        title: `${count(shipped)} shipped since yesterday\u00a0${hhmm(dayAgo ?? now)}, ${count(atWork)} at work`,
        proof: null,
      }))
  const { canStart, cannotYet, shipped } = counts
  return {
    page: seal(true as const, { at: model.at, old: isOld(model.at, now) }),
    headline,
    queued: of(parts.work, words(counts.queued)),
    split: of(
      parts.queue,
      canStart === null || cannotYet === null ? null : { canStart: count(canStart), cannotYet: count(cannotYet) },
    ),
    atWork: of(parts.work, words(counts.atWork)),
    proving: of(parts.work, words(counts.proving)),
    usual: of(parts.clock, usualAtWork(model.buckets)),
    shipped: of(parts.clock, words(shipped)),
    shippedIn: of(parts.clock, WINDOW_WORDS[model.window]),
    clock: of(parts.clock, clockOf(model, now)),
    products: productsReading(model, clockOf(model, now), now),
  }
}

// -- the meters ---------------------------------------------------------------------------------------------------------------

export interface Load {
  key: string
  name: string
  /** the share of the limit in use, 1 at the limit; null: no bar */
  share: number | null
  words: string
}

const percent = (share: number): string => `${count(Math.round(share * 100))} %`
/** A machine that answered this recently and takes no work is away by its own word, not silent. */
const ANSWERED_MS = 2 * 60_000

function loadOf(machine: MachineEntry, name: string, now: number): Load {
  const base = { key: machine.name, name }
  if (machine.state === 'off') {
    const seen = machine.lastContactAt
    const word = machine.presence === 'off' ? 'off' : 'away'
    if (seen === null) return { ...base, share: null, words: 'never heard' }
    const silent = now - Date.parse(seen) > ANSWERED_MS
    return { ...base, share: null, words: silent ? `${word} since ${timeWords(seen, now)}` : word }
  }
  const { load, loadCeiling } = machine
  if (load === null || loadCeiling === null || loadCeiling <= 0) return { ...base, share: null, words: 'load not read' }
  const share = load / loadCeiling
  return { ...base, share, words: share > 1 ? `${percent(share)}, over` : percent(share) }
}

/** The mini, the MacBook, then the others in the read's order: load now against its ceiling. */
export function machineLoads({ machines }: MachinesModel, now: number): Load[] {
  const word = machineWords(machines)
  const place = (m: MachineEntry) => (m.role === 'factory' ? 0 : m.presence !== null ? 1 : 2)
  return machines.toSorted((a, b) => place(a) - place(b)).map((m) => loadOf(m, word(m.name), now))
}

/** What GitHub still answers in the hour of `now`, the time of the reading: the account's reads against the limit. */
export function githubLoad({ github }: Pick<HostHistoryModel, 'github'>, now: number): Load {
  const hour = github.findLast((h) => Date.parse(h.resetAt) > now)
  const base = { key: 'github', name: 'GitHub' }
  if (!hour || hour.limit <= 0) return { ...base, share: null, words: 'not read this hour' }
  return { ...base, share: hour.used / hour.limit, words: percent(hour.used / hour.limit) }
}

// -- yours ----------------------------------------------------------------------------------------------------------------------

/** The lines the column shows before it says how many more there are. */
const YOURS_ROOM = 5

export interface Yours {
  /** what the empty list says */
  sentence: string
  lines: { id: string; act: string; time: string }[]
  more: string | null
}

/** His matters in the read's own order, so the lines and the rest add up to the count in the header. */
export function yoursOf({ head, matters }: Pick<YoursModel, 'head' | 'matters'>): Yours {
  const more = head.count - Math.min(matters.length, YOURS_ROOM)
  return {
    sentence: `${head.sentence}.`,
    lines: matters.slice(0, YOURS_ROOM).map(({ id, act, minutes }) => ({
      id,
      act,
      time: minutes === null ? 'no time' : `${minutes} min`,
    })),
    more: more > 0 ? `${count(more)} more on Yours` : null,
  }
}
