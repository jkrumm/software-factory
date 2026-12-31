import {
  type AccountsView,
  type AtWork,
  type DoneModel,
  HIS_RULE_WORDS,
  UPKEEP_CLASSES,
  UPKEEP_WORDS,
  LIMIT_NOW_STALE_MS,
  type YoursModel,
  NOW_WINDOWS,
  type NowDate,
  type NowHead,
  type NowLimit,
  type NowModel,
  type NowPart,
  type NowWindow,
  NOW_WORDS,
  type PlacesModel,
} from '@software-factory/contract'
import { AROUND } from './changes.ts'
import { format } from './format.ts'
import { endsSoon } from './yours.ts'
import { productsReading, type ProductsTable } from './now-products.ts'
import { FAILED, hhmm, isOld, LOADING, open, type Reading, seal, timeWords } from './sealed.ts'
import { answer } from './subscriptions.ts'

// The Overview's words and figures as pure functions over its reads (`GET /v1/now`, `/v1/places`,
// `/v1/yours`). Every figure leaves here as a sealed `Reading`; nothing here fetches or draws.

const count = (n: number): string => format.number(n)

const WINDOW_WORDS = {
  '24h': '24 hours',
  '7d': '7 days',
  '14d': '14 days',
  '30d': '30 days',
} as const satisfies Record<NowWindow, string>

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
  /** where its drawn slot ends: the running bucket ends at the reading */
  until: Date
  /** the usual day in this hour; null: not an hourly clock, or an older server */
  usualShipped: number | null
  usualAtWork: number | null
  /** each machine's load as a share of its limit, in the order of `Clock.machines`; null: not read */
  load: (number | null)[]
}

export interface Clock {
  window: NowWindow
  bucket: NowModel['bucket']
  points: ClockPoint[]
  start: Date
  /** the axis ends at the present: nothing ahead of it is drawn */
  end: Date
  readAt: Date
  /** the next two dates he would plan around, however far: a line in the head */
  next: ClockDate[]
  /** the kind that holds the factory back this minute; null: not named */
  limit: string | null
  /** the machines whose load is drawn; none: the window has no series */
  machines: { key: string; name: string; now: number | null }[]
  /** the server could not read the series: said, never an absent lane */
  loadUnread: boolean
}

export interface ClockDate {
  at: Date
  /** "08:59 your free reset ends" */
  words: string
  needsHim: boolean
}

/** Two dates closer than this share one rule. */
const SHARE_MS = HOUR_MS / 2

const dateWords = ({ at, words }: NowDate, now: number): string => `${timeWords(at, now)} ${words}`

/**
 * A date he would plan around is named: his subscriptions' and offers', his default being taken, and a wait that is on
 * him. Another wait's end (a dependency bump, an exemption) and GitHub's next hour keep their rule and no name.
 */
const planned = ({ kind, needsHim }: NowDate): boolean => kind !== 'github' && (kind !== 'dated' || needsHim)

/** The dates ahead, those within half an hour under one line. */
function datesAhead(dates: readonly NowDate[], now: number): ClockDate[] {
  const rules: (ClockDate & { more: number })[] = []
  for (const date of dates) {
    const at = Date.parse(date.at)
    if (at <= now) continue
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

/** A machine's mean load over the series' points of one stretch; null: none was read. */
function loadIn(points: readonly number[], load: readonly (number | null)[], from: number, to: number): number | null {
  const inside = load.flatMap((value, i) => {
    const at = points[i] ?? 0
    return value !== null && at >= from && at < to ? [value] : []
  })
  return inside.length === 0 ? null : inside.reduce((sum, value) => sum + value, 0) / inside.length
}

/** Each machine's load now as a share of its limit, by its key; a machine that takes no work has none. */
const liveLoad = ({ places }: PlacesModel): ReadonlyMap<string, number> =>
  new Map(
    places.flatMap(({ key, unit, used, limit }) =>
      unit === 'load' && used !== null && limit ? [[key, used / limit] as const] : [],
    ),
  )

export function clockOf(
  model: NowModel,
  now: number,
  /** the figures of this minute: the running bucket says them, so the head, its lane and the hover give one */
  live: { atWork?: number | null; queued?: number | null; load?: ReadonlyMap<string, number> | undefined } = {},
): Clock | null {
  const [first] = model.buckets
  const readAt = model.parts.clock.readAt
  if (!first || readAt === null) return null
  const size = BUCKET_MS[model.bucket]
  const floor = (ms: number) => Math.floor(ms / size) * size
  // an old reading is followed by the hours nobody read, up to now
  const end = Math.max(now, Date.parse(readAt))
  const seriesAt = model.series?.points.map((point) => Date.parse(point.at)) ?? []
  // now is the live read's, never the series': a point is a mean over its stretch and outlives a silent machine
  const machines = (model.series?.machines ?? []).map((machine) => ({
    ...machine,
    now: live.load?.get(machine.key) ?? null,
  }))
  return {
    window: model.window,
    bucket: model.bucket,
    machines: machines.map(({ key, name, now }) => ({ key, name, now })),
    loadUnread: model.series === null,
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
        atWork: (b.running ? live.atWork : null) ?? b.atWork,
        queued: (b.running ? live.queued : null) ?? b.queued,
        // the running bucket is the live read's where there is one, else the mean so far like every other bucket
        load: machines.map((machine) =>
          b.running && live.load ? machine.now : loadIn(seriesAt, machine.load, from, from + size),
        ),
        running: b.running,
        until: new Date(b.running ? to : from + size),
        usualShipped: b.usual?.shipped ?? null,
        usualAtWork: b.usual?.atWork ?? null,
      }
    }),
    start: new Date(floor(Date.parse(first.from))),
    end: new Date(end),
    readAt: new Date(readAt),
    next: datesAhead(model.dates.filter(planned), now).slice(0, 2),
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
  // the stretch is over: no date ahead is named under it
  return { ...clock, points, start: first.from, end: new Date(Math.min(+clock.end, +last.to)), next: [] }
}

export const mean = (value: number): string => format.number(value, { maximumFractionDigits: 0 })

/** The bucket an address names, on this clock; null: it names none of this window. */
export function pointAt(clock: Clock, at: string): ClockPoint | null {
  const ms = Date.parse(at)
  if (Number.isNaN(ms)) return null
  return clock.points.find((point) => point.key === bucketKey(ms, clock.bucket)) ?? null
}

export const pointWords = (point: ClockPoint): string =>
  `${count(point.shipped)} shipped, on average ${mean(point.atWork)} ${NOW_WORDS.atWork.word} and ${mean(point.queued)} ${NOW_WORDS.queued.word}`

/** A share of a limit: "118 %". */
export const percent = (share: number): string => `${mean(share * 100)}\u00a0%`

/** One hour in one sentence, every lane of the clock. */
export function hourWords(point: ClockPoint, machines: Clock['machines'], held: string | null): string {
  const load = machines.flatMap((machine, i) => {
    const share = point.load[i]
    return share == null ? [] : [`${machine.name} ${percent(share)}`]
  })
  return [pointWords(point), load.length > 0 ? `load ${load.join(', ')}` : null, held]
    .filter((words) => words !== null)
    .join(', ')
}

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
  return { lead: 'Limited by', name: words, his: words.startsWith(HIS_RULE_WORDS) }
}

export interface NowReadings {
  /** when the page was read */
  page: Reading<true>
  headline: Reading<NowHead>
  held: Reading<Held>
  queued: Reading<string>
  split: Reading<{ canStart: string; cannotYet: string }>
  atWork: Reading<string>
  proving: Reading<string>
  /** at work on average over seven days, what the figure now stands against */
  usual: Reading<string>
  shipped: Reading<string>
  /** the window `shipped` counts */
  shippedIn: Reading<string>
  clock: Reading<Clock>
  products: Reading<ProductsTable>
  /** what nobody can use now: the `faults` of `/v1/now`; a null answer (not read) is a failed reading */
  faults: Reading<Faults>
  /** the stretch the figures are of, `to` as the read cut it, and its outages; absent: they are of now and the window */
  stretch?: Reading<NonNullable<NowModel['stretch']>>
}

const every = (reading: Reading<never>): NowReadings => ({
  page: reading,
  headline: reading,
  held: reading,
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

/** The upkeep of a stretch as one line, "4 upkeep: 3 alerts, 1 other"; null: none. */
export function upkeepWords({ count: all, byClass }: DoneModel['upkeep']): string | null {
  if (all === 0) return null
  const classes = UPKEEP_CLASSES.filter((name) => byClass[name] > 0)
  return `${count(all)} upkeep: ${classes.map((name) => `${count(byClass[name])} ${UPKEEP_WORDS[name]}`).join(', ')}`
}

/** The changes that regressed in their watch; null: none. */
export const failedWords = (failed: number): string | null => {
  if (failed === 0) return null
  return failed === 1 ? '1 change failed its watch' : `${count(failed)} changes failed their watch`
}

/** "23:00 to 01:00"; one that began over a day ago names its days. */
function hoursWordsOf({ from, to }: { from: string; to: string }, now: number): string {
  const [start, end] = [new Date(from), new Date(to)]
  if (now - +start < 24 * HOUR_MS) return `${hhmm(start)} to ${hhmm(end)}`
  return `${format.date(start, 'weekday')} ${hhmm(start)} to ${format.date(end, 'weekday')} ${hhmm(end)}`
}

const words = (n: number | null): string | null => (n === null ? null : count(n))

/** The agents at work are counted from two answers: where a part of either is old, head and belt both turn grey. */
export const agentsOld = (now: NowModel, work: AtWork, clock: number): boolean =>
  isOld(now.at, clock) ||
  isOld(work.at, clock) ||
  [now.parts.work, now.parts.queue, now.parts.clock].some(
    (part) => part.state !== 'ok' || (part.readAt !== null && isOld(part.readAt, clock, undefined, now.at)),
  )

/** The Overview's figures, each with the reading it came from: a part that failed or grew old takes only its own along. */
export function nowReadings(
  query: { data: NowModel | undefined; isError: boolean },
  now: number,
  work: { data: AtWork | undefined; isError: boolean },
  // required: an omitted read would leave every machine without a load now
  places: PlacesModel | undefined,
): NowReadings {
  const model = query.data
  if (model === undefined) return every(query.isError ? FAILED : LOADING)
  const { counts, parts, limit } = model
  const partOld = (part: NowPart) =>
    part.state === 'old' || (part.readAt !== null && isOld(part.readAt, now, undefined, model.at))
  const of = <T>(part: NowPart, value: T | null): Reading<T> =>
    seal(part.state === 'failed' ? null : value, { at: part.readAt, old: partOld(part) })
  // a limit's look is taken every few minutes, so its own time is judged by the server's rule for it
  const limited = model.head.kind === 'limit' ? limit : null
  const headline = seal(model.head, {
    at: limited?.readAt ?? model.at,
    old: isOld(model.at, now) || (limited !== null && isOld(limited.readAt, now, LIMIT_NOW_STALE_MS, model.at)),
  })
  const held = limit
    ? seal(heldOf(limit), {
        at: limit.readAt,
        old: isOld(model.at, now) || isOld(limit.readAt, now, LIMIT_NOW_STALE_MS, model.at),
      })
    : of(parts.work, NOT_NAMED)
  // the agents at work and the changes in their Watch are counted by the belt's answer, so head and belt agree
  const atWork = (count_: (model: AtWork) => number): Reading<string> => {
    if (!work.data) return work.isError ? FAILED : LOADING
    return seal(count(count_(work.data)), { at: work.data.at, old: agentsOld(model, work.data, now) })
  }
  const { canStart, cannotYet, shipped } = counts
  const stretch = model.stretch ?? null
  // in a stretch the figures of now are its means, and say so
  const mean_ = (part: NowPart, value: number | null) => of(part, value === null ? null : `about ${count(value)}`)
  const clock = clockOf(model, now, {
    atWork: !stretch && work.data && !agentsOld(model, work.data, now) ? work.data.agents.length : null,
    // an old count never stands in for the running bucket, as for the agents above
    queued: stretch || parts.work.state !== 'ok' || partOld(parts.work) ? null : counts.queued,
    load: places && !isOld(places.at, now, undefined, model.at) ? liveLoad(places) : undefined,
  })
  return {
    page: seal(true as const, { at: model.at, old: isOld(model.at, now) }),
    headline,
    held,
    queued: stretch ? mean_(parts.work, counts.queued) : of(parts.work, words(counts.queued)),
    split: of(
      parts.queue,
      canStart === null || cannotYet === null ? null : { canStart: count(canStart), cannotYet: count(cannotYet) },
    ),
    atWork: stretch ? mean_(parts.work, counts.atWork) : atWork((model) => model.agents.length),
    proving: stretch ? mean_(parts.work, counts.proving) : atWork((model) => model.proving.length),
    usual: of(parts.clock, words(model.usualAtWork ?? null)),
    shipped: of(parts.clock, words(shipped)),
    shippedIn: of(parts.clock, stretch ? hoursWordsOf(stretch, now) : WINDOW_WORDS[model.window]),
    ...(stretch ? { stretch: seal(stretch, { at: model.at, old: isOld(model.at, now) }) } : {}),
    clock: of(parts.clock, clock),
    products: productsReading(model, clock, now),
    faults: seal(model.faults === null ? null : faultsOf(model.faults), { at: model.at, old: isOld(model.at, now) }),
  }
}

// -- what the rail says ----------------------------------------------------------------------------------------------------

/** What nobody can use now (`faults` of `GET /v1/now`), in words: up to two products by name, more as a count. */
export interface Faults {
  count: number
  words: string
}

export function faultsOf({ count: broken, names }: NonNullable<NowModel['faults']>): Faults {
  if (broken === 0) return { count: 0, words: '' }
  // a product is named only when every open fault has a name: a work repo's is counted and never named
  const named = broken <= 2 && names.length === broken
  const products = [...new Set(names)]
  return { count: broken, words: named ? `${count(broken)} broken: ${products.join(', ')}` : `${count(broken)} broken` }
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

/** The act of his that helps right now, in words; null: none, and an old reading asks nothing of him. */
function actWords(held: Reading<Held>, pool: Reading<PoolWords>): string | null {
  const limit = open(held)
  const accounts = open(pool)
  if (limit?.his && held.state === 'live') return [limit.lead, limit.name].filter(Boolean).join(' ')
  return accounts?.his && pool.state === 'live' ? accounts.words : null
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
  const name = limit ? [limit.lead, limit.name].filter(Boolean).join(' ') : ''
  if (down && down.count > 0) return { tone: 'down', words: down.words }
  const act = actWords(held, pool)
  if (act !== null) return { tone: 'act', words: act }
  // The order is the rule. What is known speaks at once: red, then amber, then a read that failed or aged (never calm).
  // Only then does a read still loading hold the card back, and only with every read landed is it unknown or calm.
  const unread = [...shown, held.state, faults.state, pool.state].some((state) => state === 'failed' || state === 'old')
  if (refreshFailed || unread) return { tone: 'unread', words: 'the last reading is missing' }
  if ([...shown, held.state, faults.state, pool.state].includes('loading')) return { tone: 'loading', words: 'reading' }
  if (limit?.unknown) return { tone: 'unread', words: 'what holds it back is not known' }
  return { tone: 'calm', words: name || 'no limit named' }
}

/** Whether the rail cannot say what is broken and who works: a read of it failed or aged, and missing never looks calm. */
export function railBlind(
  faults: Reading<Faults>,
  atWork: Reading<unknown>,
  /** the last refresh of the head's reads failed, though an older answer may still read as live */
  missed: boolean,
): boolean {
  const unread = (reading: Reading<unknown>) => reading.state === 'failed' || reading.state === 'old'
  return missed || unread(faults) || unread(atWork)
}

// -- the meters ---------------------------------------------------------------------------------------------------------------

export interface Load {
  key: string
  name: string
  /** the share of the limit in use, 1 at the limit; null: no bar */
  share: number | null
  words: string
}

// -- yours ----------------------------------------------------------------------------------------------------------------------

/** The rows the column shows before it says how many more there are. */
const YOURS_ROOM = 4

export interface Yours {
  sentence: string
  count: number
  /** `ends`: the time of an end within a day, else null */
  lines: { id: string; act: string; product: string | null; time: string | null; ends: string | null }[]
  more: string | null
}

/** His matters, one that ends within a day first, then the read's order; the rows and the rest add up to the count. */
export function yoursOf({ head, matters }: Pick<YoursModel, 'head' | 'matters'>, now: number): Yours {
  const lines = matters.toSorted((a, b) => Number(endsSoon(b, now)) - Number(endsSoon(a, now))).slice(0, YOURS_ROOM)
  const more = head.count - lines.length
  return {
    sentence: `${head.sentence}.`,
    count: head.count,
    lines: lines.map((matter) => ({
      id: matter.id,
      act: matter.act,
      product: matter.product,
      time: matter.minutes === null ? null : `${matter.minutes} min`,
      ends: endsSoon(matter, now) ? matter.endsAt : null,
    })),
    more: more > 0 ? `${count(more)} more` : null,
  }
}

export type Figures = Pick<NowReadings, 'atWork' | 'usual' | 'split'>

/** "20 at work, usually 18. 172 can start, 37 cannot yet."; only what was read just now, and null without any. */
export function figureWords({ atWork, usual, split }: Figures): string | null {
  const live = <T>(reading: Reading<T>): T | null => (reading.state === 'live' ? (open(reading) ?? null) : null)
  const at = live(atWork)
  const often = live(usual)
  const queue = live(split)
  const words = [
    at === null ? null : `${at} ${NOW_WORDS.atWork.word}${often === null ? '' : `, usually ${often}`}.`,
    queue === null
      ? null
      : `${queue.canStart} ${NOW_WORDS.canStart.word}, ${queue.cannotYet} ${NOW_WORDS.cannotYet.word}.`,
  ].filter((part) => part !== null)
  return words.length === 0 ? null : words.join(' ')
}
