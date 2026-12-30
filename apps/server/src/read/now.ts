import {
  countWaits,
  type FaultsModel,
  countByCause,
  limitName,
  NOW_BUCKETS,
  NOW_WEEK_AWAY_MS,
  type NowWeek,
  type NowLimit,
  type NowModel,
  type NowPart,
  type NowPartName,
  type NowReason,
  type NowWindow,
  queueHoldsOf,
  FAULT_WORK_NAME,
  RUNWAY_PACE_DAYS,
  runwayHoursOf,
  type RunwayModel,
  runwayPaceOf,
  runwayRangeOf,
  PLACE_QUEUE_KINDS,
} from '@software-factory/contract'
import { reportLine, requestPart } from '../kernel/telemetry.ts'
import { type QueueReasons, readOpenIssueRows } from './flow.ts'
import { readLimitNow } from './limit-now.ts'
import { awayFromOf, type NowFactSources, readHeadAndDates } from './now-facts.ts'
import { whyWords } from './now-why.ts'
import { readWeek } from './now-week.ts'
import { meansOf, type NowBucket, USUAL_DAYS, usualOf } from './now-means.ts'
import { queuedCause } from './wait-cause.ts'
import { readStretch, type Stretch } from './now-stretch.ts'
import { readStateIntervals } from './flow-trend.ts'
import { OTHER, readProductRows } from './product-rows.ts'
import { readProductsFile } from './roadmap.ts'
import { readRunway } from './runway.ts'
import { hasSeries, readMachineRows, SERIES_LEAD_MS, type SeriesHost, seriesOf } from './now-series.ts'
import type { SeatTable } from './seats.ts'
import { shippedSince } from './ship-split.ts'

export { meansOf, type NowBucket } from './now-means.ts'

/**
 * The factory now (`GET /v1/now`): the counts, the clock and every product, in the words of the contract's `now.ts`. Four
 * readings, each of which may fail alone; a failed one answers its last figures as `old`. A work repo is in `other`
 * alone, for every caller. Read-only SQL.
 */

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const WINDOW_MS = { '24h': DAY_MS, '7d': 7 * DAY_MS, '14d': 14 * DAY_MS, '30d': 30 * DAY_MS } as const satisfies Record<
  NowWindow,
  number
>
const BUCKET_MS = { hour: HOUR_MS, '3h': 3 * HOUR_MS, day: DAY_MS } as const

export interface NowSources extends NowFactSources {
  /**
   * Keeps what moves slowly and costs most of the answer (how long the work lasts, the states behind the clock's means, the
   * week's plan rows);
   * absent, each answer reads it anew. Counts, the queue and ships are always read anew.
   */
  slow?: <T>(key: string, read: () => Promise<T>) => Promise<T>
  queueReasons?: (() => Promise<QueueReasons | null>) | undefined
  seatTable?: SeatTable | undefined
  /** the products file (`config/products.json`) */
  productsFile: string
  /** what is broken now (`read/faults.ts`, which reads this module's product rows: it is handed in); absent, none is read */
  faults?: ((now: Date) => Promise<FaultsModel>) | undefined
  /** the window in steps (`NowModel.series`) with these step hosts beside the mini; absent, no series is read */
  seriesHosts?: (() => Promise<readonly SeriesHost[]>) | undefined
}

/** A number per row (a product or `OTHER`); the headline is their sum, so the two cannot disagree. */
type PerRow = ReadonlyMap<string, number>
const sumOf = (rows: PerRow): number => [...rows.values()].reduce((total, n) => total + n, 0)
const tally = (rows: Iterable<string>): Map<string, number> => {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row, (counts.get(row) ?? 0) + 1)
  return counts
}

/** The buckets of a window that ends at `now`, on UTC multiples of their size: the first is cut at the window's start, the last at `now`. */
export function nowBuckets(now: Date, window: NowWindow): NowBucket[] {
  const size = BUCKET_MS[NOW_BUCKETS[window]]
  const end = now.getTime()
  const buckets: NowBucket[] = []
  for (let from = end - WINDOW_MS[window]; from < end;) {
    const full = (Math.floor(from / size) + 1) * size
    buckets.push({ from, to: Math.min(full, end), running: full > end })
    from = full
  }
  return buckets
}

/** The kinds that keep a queued Issue from an agent beside the host, an account and the pace; empty: it can start. */
export function holdsOf(state: string, queue: QueueReasons, id: string): string[] {
  if (state === 'settling') return ['settling']
  const reason = queue.get(id)
  if (!reason) return []
  return queueHoldsOf(reason.kinds ?? [reason.kind])
}

/**
 * The kind a waiting Issue is counted by, beside its cause (`queuedCause`): a change held on others whose wait is only the
 * days after a closed one waits for a date, and one behind a plan he put off waits for that plan.
 */
export function countedKind(
  hold: string,
  reason:
    | { cause?: { kind: string } | undefined; later?: string | undefined; waitsFor?: readonly string[] | undefined }
    | undefined,
): string {
  if (hold !== 'chain' || !reason) return hold
  if (reason.cause?.kind === 'hold') return 'date'
  return !reason.waitsFor?.length && reason.later !== undefined ? 'plan_later' : hold
}

/** The counted kinds by cause, the largest first: kinds of one cause are one row under one of their names. */
const reasonsOf = (counts: ReadonlyMap<string, number>): NowReason[] =>
  countByCause([...counts].map(([kind, count]) => ({ kind, words: limitName(kind), count }))).sort(
    (a, b) => b.count - a.count || a.kind.localeCompare(b.kind),
  )

/** An Issue counts once for a cause, however many of its holds name it. */
const oneEachCause = (holds: readonly string[]): string[] => [
  ...new Map(holds.map((hold) => [limitName(hold), hold])).values(),
]

type Rows = Awaited<ReturnType<typeof readProductRows>>
type OpenRows = Awaited<ReturnType<typeof readOpenIssueRows>>

const UNSTARTED: ReadonlySet<string> = new Set(['queued', 'settling'])

function workOf(open: OpenRows, rows: Rows) {
  const rowsIn = (states: ReadonlySet<string>) =>
    tally(open.filter((issue) => states.has(issue.state)).map((issue) => rows.rowOf(issue.repo) ?? OTHER))
  return {
    atWork: rowsIn(new Set(['working'])),
    proving: rowsIn(new Set(['watching'])),
    queued: rowsIn(UNSTARTED),
  }
}

export function queueOf(open: OpenRows, rows: Rows, queue: QueueReasons) {
  const waiting = open
    .filter((issue) => UNSTARTED.has(issue.state))
    .map((issue) => {
      const row = rows.rowOf(issue.repo) ?? OTHER
      const holds = holdsOf(issue.state, queue, issue.id)
      const reason = issue.state === 'settling' ? undefined : queue.get(issue.id)
      // only the kind and who ends it are counted, so no change needs its name here
      const cause = queuedCause({
        kind: holds[0] ?? reason?.kind ?? null,
        reason,
        product: row,
        change: (id) => ({ kind: 'change', id, short: id, title: id, product: null }),
      })
      const [first, ...rest] = holds
      return { row, holds: first === undefined ? holds : [countedKind(first, reason), ...rest], cause }
    })
  const own = new Map<string, NowReason>()
  for (const name of rows.names) {
    const mine = waiting.filter((issue) => issue.row === name)
    const top = reasonsOf(tally(mine.flatMap((issue) => oneEachCause(issue.holds))))[0]
    if (top && top.count * 2 > mine.length) own.set(name, top)
  }
  return {
    canStart: tally(waiting.filter((issue) => issue.holds.length === 0).map((issue) => issue.row)),
    cannotYet: tally(waiting.filter((issue) => issue.holds.length > 0).map((issue) => issue.row)),
    reasons: reasonsOf(tally(waiting.flatMap((issue) => issue.holds.slice(0, 1)))),
    waits: countWaits(waiting.map((issue) => issue.cause)),
    places: tally(waiting.filter((issue) => PLACE_QUEUE_KINDS.has(issue.holds[0] ?? '')).map((issue) => issue.row)),
    own,
  }
}

/** The agents at work as a mean over the buckets, each by its length; null: no time was read. */
export function meanAtWork(buckets: NowModel['buckets']): number | null {
  const lengths = buckets.map((b) => Date.parse(b.to) - Date.parse(b.from))
  const whole = lengths.reduce((sum, ms) => sum + ms, 0)
  return whole <= 0 ? null : Math.round(buckets.reduce((sum, b, i) => sum + b.atWork * (lengths[i] ?? 0), 0) / whole)
}

async function readClock(
  { sql, slow = readNew }: Pick<NowSources, 'sql' | 'slow'>,
  rows: Rows,
  { now, window }: { now: Date; window: NowWindow },
) {
  const buckets = nowBuckets(now, window)
  const origin = new Date(now.getTime() - WINDOW_MS[window])
  // the usual day is drawn over the hourly window alone, and reads the week before it
  const since = window === '24h' ? new Date(origin.getTime() - USUAL_DAYS * DAY_MS) : origin
  const [intervals, closed] = await Promise.all([
    // the series' first point reaches back before the window
    slow(`intervals|${window}`, () =>
      readStateIntervals(sql, { now, origin: new Date(since.getTime() - SERIES_LEAD_MS) }),
    ),
    shippedSince(sql, since),
  ])
  const shipped = new Map<string, number[]>()
  const lastDay: string[] = []
  for (const issue of closed) {
    // an Issue of no project is left out, as the headline's `shipped24h` leaves it
    const row = rows.rowOf(issue.repo)
    if (row === null || issue.at < origin) continue
    // one stamped after `now` (clock skew) counts to the last bucket, as the ship split counts it
    const found = buckets.findIndex((bucket) => issue.at.getTime() < bucket.to)
    const i = found === -1 ? buckets.length - 1 : found
    const perBucket = shipped.get(row) ?? buckets.map(() => 0)
    perBucket[i] = (perBucket[i] ?? 0) + 1
    shipped.set(row, perBucket)
    if (issue.at.getTime() >= now.getTime() - DAY_MS) lastDay.push(row)
  }
  const atWork = meansOf(
    buckets,
    intervals.filter((interval) => interval.state === 'working'),
  )
  const queued = meansOf(
    buckets,
    intervals.filter((interval) => UNSTARTED.has(interval.state)),
  )
  const usual =
    window === '24h'
      ? usualOf(
          buckets,
          intervals.filter((interval) => interval.state === 'working'),
          closed.flatMap((issue) => (rows.rowOf(issue.repo) === null ? [] : [issue.at.getTime()])),
        )
      : null
  const byRow = Map.groupBy(intervals, (interval) => rows.rowOf(interval.repo) ?? OTHER)
  const perRow = (held: (state: string) => boolean) =>
    new Map(
      [...byRow].map(([row, mine]) => [
        row,
        meansOf(
          buckets,
          mine.filter((interval) => held(interval.state)),
        ),
      ]),
    )
  return {
    working: intervals.filter((interval) => interval.state === 'working'),
    unstarted: intervals.filter((interval) => UNSTARTED.has(interval.state)),
    atWorkPerRow: perRow((state) => state === 'working'),
    queuedPerRow: perRow((state) => UNSTARTED.has(state)),
    shipped,
    shipped24h: tally(lastDay),
    buckets: buckets.map((bucket, i) => ({
      from: new Date(bucket.from).toISOString(),
      to: new Date(bucket.to).toISOString(),
      running: bucket.running,
      shipped: [...shipped.values()].reduce((total, perBucket) => total + (perBucket[i] ?? 0), 0),
      atWork: atWork[i] ?? 0,
      queued: queued[i] ?? 0,
      ...(usual?.[i] ? { usual: usual[i] } : {}),
    })),
  }
}

/** The runway's hours of a product: its one repo's, else its repos' work over what they deliver together. */
function hoursOf(now: Date, projects: RunwayModel['projects']): number | null {
  const [only] = projects
  if (only && projects.length === 1) return only.hours
  const weighed = projects.every((project) => project.minutes !== null)
  const minutes = weighed ? projects.reduce((total, project) => total + (project.minutes ?? 0), 0) : null
  const paces = RUNWAY_PACE_DAYS.map((windowDays) => {
    const perDay = projects.reduce(
      (total, project) => total + (project.paces.find((pace) => pace.windowDays === windowDays)?.minutesPerDay ?? 0),
      0,
    )
    return runwayPaceOf({ now, minutes, deliveredMinutes: perDay * windowDays, windowDays })
  })
  return runwayHoursOf(runwayRangeOf(paces))
}

function lastsOf(now: Date, rows: Rows, runway: RunwayModel) {
  const of = (name: string) => runway.projects.filter((p) => rows.productOf(p.project) === name)
  return {
    all: runway.all.hours,
    products: new Map(rows.names.map((name) => [name, hoursOf(now, of(name))])),
    dated: runway.dated.flatMap((wait) =>
      wait.date === null
        ? []
        : [{ ...wait, date: wait.date, his: wait.kind === 'owner' || wait.kind === 'switch', of: wait.kind }],
    ),
  }
}

const readNew = <T>(_key: string, read: () => Promise<T>): Promise<T> => read()

async function readReasons({ queueReasons }: NowSources): Promise<QueueReasons> {
  const queue = await queueReasons?.()
  if (!queue) throw new Error('the queue reasons were not read')
  return queue
}

/** The limit of this minute with its product's name; null where it cannot be read, which is said in the log. */
async function readNowLimit(
  { sql }: Pick<NowSources, 'sql'>,
  rowsRead: ReturnType<typeof readProductRows>,
  now: Date,
): Promise<NowLimit | null> {
  try {
    const rows = await rowsRead
    return await readLimitNow(sql, now, { productOf: (project) => rows.rowOf(project) || null })
  } catch (error) {
    reportLine('warn', `the now read has no limit: ${String(error)}`, 'read.now_part_failed', { part: 'limit' })
    return null
  }
}

/**
 * "The week" where it is asked for: after an absence of `NOW_WEEK_AWAY_MS`, over it, else for `window=7d` over seven days.
 * Absent: not asked. Null: it could not be read, which is said in the log.
 */
async function readNowWeek(
  sources: Pick<NowSources, 'sql' | 'productsFile' | 'slow'>,
  {
    now,
    window,
    from,
    rowsRead,
  }: { now: Date; window: NowWindow; from: Date | null; rowsRead: ReturnType<typeof readProductRows> },
): Promise<NowWeek | null | undefined> {
  const away = from && now.getTime() - from.getTime() >= NOW_WEEK_AWAY_MS ? from : null
  if (!away && window !== '7d') return undefined
  try {
    const { rowOf } = await rowsRead
    return await readWeek(sources.sql, {
      now,
      from: away ?? new Date(now.getTime() - WINDOW_MS['7d']),
      productsFile: sources.productsFile,
      rowOf,
      ...(sources.slow && { slow: sources.slow }),
    })
  } catch (error) {
    reportLine('warn', `the now read has no week: ${String(error)}`, 'read.now_part_failed', { part: 'week' })
    return null
  }
}

/** The series' stored rows and hosts, read beside the parts so they add no time of their own; null: no series asked. */
function startMachineRows(
  { sql, slow = readNew, seriesHosts }: Pick<NowSources, 'sql' | 'slow' | 'seriesHosts'>,
  { now, window }: { now: Date; window: NowWindow },
) {
  if (!seriesHosts || !hasSeries(window)) return null
  const origin = new Date(now.getTime() - WINDOW_MS[window] - SERIES_LEAD_MS)
  const read = Promise.all([slow(`series|${window}`, () => readMachineRows(sql, { now, origin })), seriesHosts()])
  // awaited after the parts: a failure before then is not unhandled
  read.catch(() => {})
  return read
}

/** The window in steps; null where it cannot be read, which is said in the log; absent: not asked, or none for the window. */
async function readNowSeries(
  machines: ReturnType<typeof startMachineRows>,
  clock: Pick<Awaited<ReturnType<typeof readClock>>, 'working' | 'unstarted'> | null,
  { now, window }: { now: Date; window: NowWindow },
): Promise<NowModel['series']> {
  if (!machines || !hasSeries(window)) return undefined
  if (!clock) return null
  try {
    const [rows, hosts] = await machines
    const windowMs = WINDOW_MS[window]
    return seriesOf({ now, window, windowMs, working: clock.working, queued: clock.unstarted, rows, hosts })
  } catch (error) {
    reportLine('warn', `the now read has no series: ${String(error)}`, 'read.now_part_failed', { part: 'series' })
    return null
  }
}

/** The open faults as the rail counts them: a work repo's is counted and never named. */
function openFaults(broken: FaultsModel['faults'] | null): NowModel['faults'] {
  const open = broken?.filter((fault) => fault.endedAt === null)
  return open
    ? { count: open.length, names: open.filter((fault) => fault.name !== FAULT_WORK_NAME).map((fault) => fault.name) }
    : null
}

/** What is and was broken; null where it cannot be read, which is said in the log. */
async function readNowFaults({ faults }: Pick<NowSources, 'faults'>, now: Date): Promise<FaultsModel['faults'] | null> {
  if (!faults) return null
  try {
    return (await faults(now)).faults
  } catch (error) {
    reportLine('warn', `the now read has no faults: ${String(error)}`, 'read.now_part_failed', { part: 'faults' })
    return null
  }
}

/** A read of the factory now; it holds the last good figures of each part, for the time a newer try fails. */
export function nowReader(
  sources: NowSources,
): (options: {
  now: Date
  window: NowWindow
  since?: Date | undefined
  stretch?: Stretch | undefined
}) => Promise<NowModel> {
  const last = new Map<string, { at: Date; value: unknown }>()
  /** `key` names what the figures depend on: the clock's are of one window */
  async function part<T>(
    key: Exclude<NowPartName, 'clock'> | `clock|${NowWindow}`,
    now: Date,
    read: () => Promise<T>,
  ): Promise<NowPart & { value: T | null }> {
    try {
      const value = await requestPart(`now.${key.split('|')[0]}`, read)
      last.set(key, { at: now, value })
      return { state: 'ok', readAt: now.toISOString(), value }
    } catch (error) {
      reportLine('warn', `the now read has no new ${key}: ${String(error)}`, 'read.now_part_failed', { part: key })
      const kept = last.get(key) as { at: Date; value: T } | undefined
      return kept
        ? { state: 'old', readAt: kept.at.toISOString(), value: kept.value }
        : { state: 'failed', readAt: null, value: null }
    }
  }

  return async ({ now, window, since, stretch }) => {
    const { sql } = sources
    // shared by the parts that need them: each awaits its own, so one that rejects fails only those
    const rowsRead = readProductRows(sql, sources.productsFile)
    const openRead = readOpenIssueRows(sql)
    const reasonsRead = readReasons(sources)
    for (const shared of [rowsRead, openRead, reasonsRead]) shared.catch(() => {})
    const machineRows = startMachineRows(sources, { now, window })

    const [work, queue, clock, lasts] = await Promise.all([
      part('work', now, async () => workOf(await openRead, await rowsRead)),
      part('queue', now, async () => queueOf(await openRead, await rowsRead, await reasonsRead)),
      part(`clock|${window}`, now, async () => readClock(sources, await rowsRead, { now, window })),
      part('lasts', now, async () => {
        const [rows, reasons, productsFile] = await Promise.all([
          rowsRead,
          reasonsRead,
          readProductsFile(sources.productsFile),
        ])
        const { slow = readNew } = sources
        const runway = await slow('lasts', () =>
          readRunway(sql, { now, queue: reasons, productsFile, seatTable: sources.seatTable }),
        )
        return { names: rows.names, ...lastsOf(now, rows, runway) }
      }),
    ])

    // the usual day is of seven days on every window, so the line reads the same wherever it stands
    const week =
      window === '7d'
        ? clock
        : await part('clock|7d', now, async () => readClock(sources, await rowsRead, { now, window: '7d' }))
    const asked = stretch
      ? await requestPart('now.stretch', () => readStretch(sql, { ...stretch, now, rows: rowsRead }))
      : null
    // what only the present knows has no figure in a stretch
    const perRow = asked
      ? {
          atWork: asked.atWork,
          proving: asked.proving,
          queued: asked.queued,
          canStart: null,
          cannotYet: null,
          shipped: asked.shipped,
          shipped24h: asked.shipped,
        }
      : {
          atWork: work.value?.atWork,
          proving: work.value?.proving,
          queued: work.value?.queued,
          canStart: queue.value?.canStart,
          cannotYet: queue.value?.cannotYet,
          shipped:
            clock.value && new Map([...clock.value.shipped].map(([row, n]) => [row, n.reduce((a, b) => a + b, 0)])),
          shipped24h: clock.value?.shipped24h,
        }
    /** the figures of one row, or of the headline; null where the part was never read */
    const figures = (of: (rows: PerRow) => number) => {
      const figure = (rows: PerRow | null | undefined): number | null => (rows ? of(rows) : null)
      return {
        atWork: figure(perRow.atWork),
        proving: figure(perRow.proving),
        queued: figure(perRow.queued),
        canStart: figure(perRow.canStart),
        cannotYet: figure(perRow.cannotYet),
        shipped: figure(perRow.shipped),
        shipped24h: figure(perRow.shipped24h),
      }
    }
    const rowFigures = (name: string) => ({
      ...figures((rows) => rows.get(name) ?? 0),
      shippedPerBucket: clock.value?.shipped.get(name) ?? (clock.value?.buckets ?? []).map(() => 0),
      atWorkPerBucket: clock.value?.atWorkPerRow.get(name) ?? (clock.value?.buckets ?? []).map(() => 0),
      queuedPerBucket: clock.value?.queuedPerRow.get(name) ?? (clock.value?.buckets ?? []).map(() => 0),
    })
    // an old part may still hold a product that has left: it keeps its row, so the rows add up
    const seen = new Set(Object.values(perRow).flatMap((rows) => (rows ? [...rows.keys()] : [])))
    const names = [
      ...new Set([...(await rowsRead.then((rows) => rows.names).catch(() => lasts.value?.names ?? [])), ...seen]),
    ]
      .filter((name) => name !== OTHER)
      .sort((a, b) => a.localeCompare(b))
    const [limit, broken] = await Promise.all([
      requestPart('now.limit', () => readNowLimit(sources, rowsRead, now)),
      requestPart('now.faults', () => readNowFaults(sources, now)),
    ])
    const series = await requestPart('now.series', () => readNowSeries(machineRows, clock.value, { now, window }))
    const rows = await rowsRead.catch(() => null)
    const from = await awayFromOf(sql, since, now)
    // the week is told of up to now: a stretch of hours has none
    const undertakings = stretch
      ? undefined
      : await requestPart('now.week', () => readNowWeek(sources, { now, window, from, rowsRead }))
    const longAway = from !== null && now.getTime() - from.getTime() >= NOW_WEEK_AWAY_MS
    const headAndDates = await requestPart('now.head', () =>
      readHeadAndDates(sources, {
        now,
        window,
        aheadMs: WINDOW_MS[window],
        from,
        plansDone: longAway ? (undertakings?.plansDone ?? null) : null,
        limit,
        stretch:
          stretch && asked
            ? { ...stretch, shipped: asked.shipped ? sumOf(asked.shipped) : null, limit: asked.limit }
            : undefined,
        rowOf: rows?.rowOf ?? null,
        broken,
        dated: lasts.value?.dated ?? [],
      }),
    )
    const stateOf = ({ state, readAt }: NowPart): NowPart => ({ state, readAt })

    return {
      at: now.toISOString(),
      window,
      ...(stretch && asked
        ? { stretch: { from: stretch.from.toISOString(), to: stretch.to.toISOString(), broke: asked.broke } }
        : {}),
      bucket: NOW_BUCKETS[window],
      parts: { work: stateOf(work), queue: stateOf(queue), clock: stateOf(clock), lasts: stateOf(lasts) },
      limit,
      ...headAndDates,
      ...(undertakings === undefined ? {} : { undertakings }),
      faults: openFaults(broken),
      counts: { ...figures(sumOf), lastsHours: asked ? null : (lasts.value?.all ?? null) },
      cannotYetReasons: asked ? [] : (queue.value?.reasons ?? []),
      waits: asked ? [] : (queue.value?.waits ?? []),
      usualAtWork: meanAtWork(week.value?.buckets ?? []),
      why:
        asked || !work.value || !queue.value
          ? null
          : whyWords({
              atWork: sumOf(work.value.atWork),
              usual: meanAtWork(week.value?.buckets ?? []),
              queued: sumOf(work.value.queued),
              cannotYet: sumOf(queue.value.cannotYet),
              places: queue.value.places,
            }),
      buckets: clock.value?.buckets ?? [],
      ...(series === undefined ? {} : { series }),
      products: names.map((product) => ({
        product,
        ...(rows ? { key: rows.keyOf(product) } : {}),
        project: rows?.firstProject(product) ?? product,
        ...rowFigures(product),
        lastsHours: asked ? null : (lasts.value?.products.get(product) ?? null),
        own: asked ? null : (queue.value?.own.get(product) ?? null),
      })),
      other: seen.has(OTHER) ? rowFigures(OTHER) : null,
    }
  }
}
