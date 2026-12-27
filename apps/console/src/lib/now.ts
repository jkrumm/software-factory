import {
  type AccountsView,
  type AtWork,
  HIS_RULE_WORDS,
  type HostHistoryModel,
  LIMIT_NOW_STALE_MS,
  type MachineEntry,
  type MachinesModel,
  type YoursModel,
  NOW_WINDOWS,
  type NowDate,
  type NowHead,
  type NowLimit,
  type NowModel,
  type NowPart,
  type NowWindow,
} from '@software-factory/contract'
import { AROUND } from './changes.ts'
import { format } from './format.ts'
import { machineWords } from './machines.ts'
import { endsSoon, matterLine } from './yours.ts'
import { productsReading, type ProductsTable } from './now-products.ts'
import { FAILED, hhmm, isOld, LOADING, open, type Reading, seal, timeWords } from './sealed.ts'
import { answer } from './subscriptions.ts'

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
  /** what its figures count, as the read cut it; a running bucket has no end */
  counted: { from: string; to: string | undefined }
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
  /** the end of the bucket the present is in: where the reading can reach */
  present: Date
  /** the chart runs on past the present for a third of its window, for the dates ahead */
  end: Date
  readAt: Date
  /** the dates ahead that the chart draws, those within half an hour under one rule */
  rules: ClockDate[]
  /** the next two dates he would plan around, however far: the line under the chart */
  next: ClockDate[]
  /** the kind that holds the factory back this minute; null: not named */
  limit: string | null
}

export interface ClockDate {
  at: Date
  /** "08:59 your free reset ends" */
  words: string
  needsHim: boolean
}

const WINDOW_MS = { '24h': 24 * HOUR_MS, '7d': 7 * 24 * HOUR_MS, '30d': 30 * 24 * HOUR_MS } as const satisfies Record<
  NowWindow,
  number
>
/** Two dates closer than this share one rule. */
const SHARE_MS = HOUR_MS / 2

const dateWords = ({ at, words }: NowDate, now: number): string => `${timeWords(at, now)} ${words}`

/**
 * A date he would plan around is named: his subscriptions' and offers', his default being taken, and a wait that is on
 * him. Another wait's end (a dependency bump, an exemption) and GitHub's next hour keep their rule and no name.
 */
const planned = ({ kind, needsHim }: NowDate): boolean => kind !== 'github' && (kind !== 'dated' || needsHim)

function dateRules(dates: readonly NowDate[], now: number, end: number): ClockDate[] {
  const rules: (ClockDate & { more: number })[] = []
  for (const date of dates) {
    const at = Date.parse(date.at)
    if (at <= now || at > end) continue
    const last = rules.at(-1)
    if (last && at - last.at.getTime() < SHARE_MS) {
      last.more += 1
      // the one that needs him gives the shared rule its words
      if (date.needsHim && !last.needsHim) {
        last.words = dateWords(date, now)
        last.needsHim = true
      }
    } else rules.push({ at: new Date(at), words: dateWords(date, now), needsHim: date.needsHim, more: 0 })
  }
  return rules.map(({ more, words, ...rule }) => ({ ...rule, words: more === 0 ? words : `${words}, ${more} more` }))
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
  const present = floor(Math.max(now, Date.parse(readAt))) + size
  const end = present + WINDOW_MS[model.window] / 3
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
        counted: { from: b.from, to: b.running ? undefined : b.to },
        shipped: b.shipped,
        atWork: b.atWork,
        queued: b.queued,
        running: b.running,
      }
    }),
    start: new Date(floor(Date.parse(first.from))),
    present: new Date(present),
    end: new Date(end),
    readAt: new Date(readAt),
    rules: dateRules(model.dates, now, end),
    // as the chart groups them, however far ahead
    next: dateRules(model.dates.filter(planned), now, Number.POSITIVE_INFINITY).slice(0, 2),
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
  if (!first || !last) return null
  // the stretch is over: no date ahead stands on it
  const present = new Date(Math.min(+clock.present, +last.to))
  return { ...clock, points, start: first.from, end: last.to, present, rules: [], next: [] }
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

/** What holds it back in two lines for the card: the words over the name; both empty while no limit is named. */
export interface Held {
  lead: string
  name: string
  /** the limit is a rule of his own: an act of his helps */
  his: boolean
  /** no limit was stored, or nobody knows it: never calm */
  unknown?: boolean
}

const NOT_NAMED: Held = { lead: '', name: '', his: false, unknown: true }

/** The kinds "Held back by" does not fit: nothing holds the factory, or nobody knows what does. */
const OWN_TITLE: Partial<Record<NowLimit['kind'], string>> = {
  idle: 'Nothing holds it back',
  other: 'No single limit holds it back',
  unknown: 'What holds it back is not known',
}

function heldOf({ kind, words }: NowLimit): Held {
  const own = OWN_TITLE[kind]
  if (own) return { lead: '', name: own, his: false, ...(kind === 'unknown' ? { unknown: true } : {}) }
  return { lead: 'Held back by', name: words, his: words.startsWith(HIS_RULE_WORDS) }
}

/** One bar of the card: an hour of the last 24; null: nobody read it. */
export interface HourBar {
  label: string
  value: number | null
}

/** The 24 hours that end with the hour of `until`, out of an hourly clock. */
export function dayBars({ points }: Pick<Clock, 'points'>, until: number): HourBar[] {
  const last = Math.floor(until / HOUR_MS) * HOUR_MS
  return Array.from({ length: 24 }, (_, i) => {
    const from = last - (23 - i) * HOUR_MS
    return { label: hhmm(from), value: points.find((point) => point.from.getTime() === from)?.shipped ?? null }
  })
}

export interface NowReadings {
  /** when the page was read */
  page: Reading<true>
  headline: Reading<NowHead>
  held: Reading<Held>
  /** shipped by the hour over the last day; only of the 24-hour window */
  hours: Reading<HourBar[]>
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
  /** what nobody can use now: the `faults` of `/v1/now`; a null answer (not read) is a failed reading */
  faults: Reading<Faults>
}

const every = (reading: Reading<never>): NowReadings => ({
  page: reading,
  headline: reading,
  held: reading,
  hours: reading,
  queued: reading,
  split: reading,
  atWork: reading,
  proving: reading,
  usual: reading,
  shipped: reading,
  shippedIn: reading,
  clock: reading,
  products: reading,
  faults: reading,
})

/** The mean of the buckets, each by its length; null: no time was read. */
function usualAtWork(buckets: NowModel['buckets']): string | null {
  const lengths = buckets.map((b) => Date.parse(b.to) - Date.parse(b.from))
  const whole = lengths.reduce((sum, ms) => sum + ms, 0)
  if (whole <= 0) return null
  return count(Math.round(buckets.reduce((sum, b, i) => sum + b.atWork * (lengths[i] ?? 0), 0) / whole))
}

const words = (n: number | null): string | null => (n === null ? null : count(n))

/** The agents at work are counted from two answers: where a part of either is old, head and belt both turn grey. */
export const agentsOld = (now: NowModel, work: AtWork, clock: number): boolean =>
  isOld(now.at, clock) ||
  isOld(work.at, clock) ||
  [now.parts.work, now.parts.queue, now.parts.clock].some(
    (part) => part.state !== 'ok' || (part.readAt !== null && isOld(part.readAt, clock)),
  )

/** The Overview's figures, each with the reading it came from: a part that failed or grew old takes only its own along. */
export function nowReadings(
  query: { data: NowModel | undefined; isError: boolean },
  now: number,
  work: { data: AtWork | undefined; isError: boolean },
): NowReadings {
  const model = query.data
  if (model === undefined) return every(query.isError ? FAILED : LOADING)
  const { counts, parts, limit } = model
  const of = <T>(part: NowPart, value: T | null): Reading<T> =>
    seal(part.state === 'failed' ? null : value, {
      at: part.readAt,
      old: part.state === 'old' || (part.readAt !== null && isOld(part.readAt, now)),
    })
  // a limit's look is taken every few minutes, so its own time is judged by the server's rule for it
  const limited = model.head.kind === 'limit' ? limit : null
  const headline = seal(model.head, {
    at: limited?.readAt ?? model.at,
    old: isOld(model.at, now) || (limited !== null && isOld(limited.readAt, now, LIMIT_NOW_STALE_MS)),
  })
  const held = limit
    ? seal(heldOf(limit), {
        at: limit.readAt,
        old: isOld(model.at, now) || isOld(limit.readAt, now, LIMIT_NOW_STALE_MS),
      })
    : of(parts.work, NOT_NAMED)
  // the agents at work and the changes in their Watch are counted by the belt's answer, so head and belt agree
  const atWork = (count_: (model: AtWork) => number): Reading<string> => {
    if (!work.data) return work.isError ? FAILED : LOADING
    return seal(count(count_(work.data)), { at: work.data.at, old: agentsOld(model, work.data, now) })
  }
  const { canStart, cannotYet, shipped } = counts
  const clock = clockOf(model, now)
  // an old reading keeps its hours up to now: the ones after it stay empty
  const clockOld = parts.clock.state === 'old' || (parts.clock.readAt !== null && isOld(parts.clock.readAt, now))
  return {
    page: seal(true as const, { at: model.at, old: isOld(model.at, now) }),
    headline,
    held,
    hours: of(
      parts.clock,
      clock && model.window === '24h' ? dayBars(clock, clockOld ? now : clock.readAt.getTime()) : null,
    ),
    queued: of(parts.work, words(counts.queued)),
    split: of(
      parts.queue,
      canStart === null || cannotYet === null ? null : { canStart: count(canStart), cannotYet: count(cannotYet) },
    ),
    atWork: atWork((model) => model.agents.length),
    proving: atWork((model) => model.proving.length),
    usual: of(parts.clock, usualAtWork(model.buckets)),
    shipped: of(parts.clock, words(shipped)),
    shippedIn: of(parts.clock, WINDOW_WORDS[model.window]),
    clock: of(parts.clock, clock),
    products: productsReading(model, clock, now),
    faults: seal(model.faults === null ? null : faultsOf(model.faults), { at: model.at, old: isOld(model.at, now) }),
  }
}

// -- the card in the rail ---------------------------------------------------------------------------------------------------

/** What nobody can use now (`faults` of `GET /v1/now`), in words: up to two products by name, more as a count. */
export interface Faults {
  count: number
  words: string
}

export const downProjects = ({ exceptions }: Pick<PulseModel, 'exceptions'>): string[] =>
  exceptions.flatMap((e) => (e.kind !== 'stalled' && e.project !== null ? [e.project] : []))


export function faultsOf({ count: broken, names }: NonNullable<NowModel['faults']>): Faults {
  if (broken === 0) return { count: 0, words: '' }
  // a work repo's fault is counted and never named, so the names fall short of the count: then a count alone
  const named = broken <= 2 && names.length === broken
  return { count: broken, words: named ? `${count(broken)} broken: ${names.join(', ')}` : `${count(broken)} broken` }
}

/** What the card says of the subscriptions, only while the forecast is worth his eye (`pool.speaks`). */
export interface PoolWords {
  words: string
  /** only his hands help: an account lost its login */
  his: boolean
}

export function poolWords(view: AccountsView, now: Date): PoolWords {
  // a lost login is his to act on even where no forecast was read; with a forecast it is one of the reasons it speaks
  if (view.accounts.some((account) => account.enabled && !account.auth_ok))
    return { words: 'An account needs your login', his: true }
  if (!view.pool?.speaks) return { words: '', his: false }
  // the page's answer, with what goes unused behind it where that is why the forecast speaks
  const { head, under } = answer(view, now)
  return { words: under === null ? head : `${head.replace(/\.$/, '')}. ${under}`, his: false }
}

/**
 * Calm (grey) while the factory handles it, `act` (amber) when an act of his helps, `down` (red) when something in use is
 * down (an old fault stays one until a newer read), `unread` when a read it judges by failed, `loading` until every one has
 * landed: neither is calm.
 */
export type CardTone = 'calm' | 'act' | 'down' | 'unread' | 'loading'

export interface CardSignal {
  tone: CardTone
  /** the state in one line, without the place's name: the dot's label */
  words: string
}

export function cardSignal(
  held: Reading<Held>,
  faults: Reading<Faults>,
  pool: Reading<PoolWords>,
  /** the last refresh of one of the reads failed, though its older answer may still read as live */
  refreshFailed: boolean,
  /** the states of the card's other figures of `/v1/now`: each part of that read fails alone */
  shown: readonly Reading<unknown>['state'][] = [],
): CardSignal {
  const limit = open(held)
  const down = open(faults)
  const accounts = open(pool)
  const name = limit ? [limit.lead, limit.name].filter(Boolean).join(' ') : ''
  if (down && down.count > 0) return { tone: 'down', words: down.words }
  // an old reading asks nothing of him
  if (limit?.his && held.state === 'live') return { tone: 'act', words: name }
  if (accounts?.his && pool.state === 'live') return { tone: 'act', words: accounts.words }
  // The order is the rule. What is known speaks at once: red, then amber, then a read that failed or aged (never calm).
  // Only then does a read still loading hold the card back, and only with every read landed is it unknown or calm.
  const unread = [...shown, held.state, faults.state, pool.state].some((state) => state === 'failed' || state === 'old')
  if (refreshFailed || unread) return { tone: 'unread', words: 'the last reading is missing' }
  if ([...shown, held.state, faults.state, pool.state].includes('loading')) return { tone: 'loading', words: 'reading' }
  if (limit?.unknown) return { tone: 'unread', words: 'what holds it back is not known' }
  return { tone: 'calm', words: name || 'no limit named' }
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

/** The rows the column shows before it says how many more there are. */
const YOURS_ROOM = 4

export interface Yours {
  sentence: string
  /** `ends`: the time of an end within a day, else null */
  lines: { id: string; act: string; line: string; time: string; ends: string | null }[]
  more: string | null
}

/** His matters, one that ends within a day first, then the read's order; the rows and the rest add up to the count. */
export function yoursOf({ head, matters }: Pick<YoursModel, 'head' | 'matters'>, now: number): Yours {
  const lines = matters.toSorted((a, b) => Number(endsSoon(b, now)) - Number(endsSoon(a, now))).slice(0, YOURS_ROOM)
  const more = head.count - lines.length
  return {
    sentence: `${head.sentence}.`,
    lines: lines.map((matter) => ({
      id: matter.id,
      act: matter.act,
      line: matterLine(matter),
      time: matter.minutes === null ? 'no time' : `${matter.minutes} min`,
      ends: endsSoon(matter, now) ? matter.endsAt : null,
    })),
    more: more > 0 ? `${count(more)} more` : null,
  }
}
