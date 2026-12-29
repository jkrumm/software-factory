import {
  type FaultsModel,
  isQueueKind,
  limitName,
  NOW_BUCKETS,
  NOW_CAN_START,
  NOW_WEEK_AWAY_MS,
  type NowWeek,
  type NowLimit,
  type NowModel,
  type NowPart,
  type NowPartName,
  type NowReason,
  type NowWindow,
  FAULT_WORK_NAME,
  RUNWAY_PACE_DAYS,
  runwayHoursOf,
  type RunwayModel,
  runwayPaceOf,
  runwayRangeOf,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { projectOf } from '../kernel/project-of.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { type QueueReasons, readOpenIssueRows } from './flow.ts'
import { readLimitNow } from './limit-now.ts'
import { awayFromOf, type NowFactSources, readHeadAndDates } from './now-facts.ts'
import { readWeek } from './now-week.ts'
import { meansOf, type NowBucket } from './now-means.ts'
import { readStretch, type Stretch } from './now-stretch.ts'
import { readStateIntervals } from './flow-trend.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readProductsFile } from './roadmap.ts'
import { readRunway } from './runway.ts'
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

/** The row of the work repos and of Issues whose project nobody knows; no product has an empty name. */
const OTHER = ''

export interface NowSources extends NowFactSources {
  queueReasons?: (() => Promise<QueueReasons | null>) | undefined
  seatTable?: SeatTable | undefined
  /** the products file (`config/products.json`) */
  productsFile: string
  /** what is broken now (`read/faults.ts`, which reads this module's product rows: it is handed in); absent, none is read */
  faults?: ((now: Date) => Promise<FaultsModel>) | undefined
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
  return (reason.kinds ?? [reason.kind]).filter((kind) => !(isQueueKind(kind) && NOW_CAN_START[kind]))
}

const reasonsOf = (counts: ReadonlyMap<string, number>): NowReason[] =>
  [...counts]
    .map(([kind, count]) => ({ kind, words: limitName(kind), count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))

/** Which row a repo's Issues count to, and the products that have a row. */
export async function readProductRows(sql: SQL, productsPath: string) {
  const [projects, file] = await Promise.all([loadProjects(sql), readProductsFile(productsPath)])
  const products = productsOf(file, { order: [], of: () => 'Other' }, projects)
  const open = projects.filter((p) => !p.work)
  return {
    names: [...new Set(open.map((p) => products.productOf(p.name)))].sort((a, b) => a.localeCompare(b)),
    productOf: (project: string): string => products.productOf(project),
    keyOf: (product: string): string => products.keyOf(product),
    /** the project a product's row leads to: its first repo that is no work repo */
    firstProject: (product: string): string =>
      products.reposOf(product).find((repo) => !products.isWork(repo)) ?? product,
    /** the project a repo is one of; undefined: none the factory knows */
    projectName: (repo: string): string | undefined => projectOf(projects, repo)?.name,
    /** null: no project the factory knows */
    rowOf: (repo: string): string | null => {
      const project = projectOf(projects, repo)
      if (!project) return null
      return project.work ? OTHER : products.productOf(project.name)
    },
  }
}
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
    .map((issue) => ({ row: rows.rowOf(issue.repo) ?? OTHER, holds: holdsOf(issue.state, queue, issue.id) }))
  const own = new Map<string, NowReason>()
  for (const name of rows.names) {
    const mine = waiting.filter((issue) => issue.row === name)
    const top = reasonsOf(tally(mine.flatMap((issue) => [...new Set(issue.holds)])))[0]
    if (top && top.count * 2 > mine.length) own.set(name, top)
  }
  return {
    canStart: tally(waiting.filter((issue) => issue.holds.length === 0).map((issue) => issue.row)),
    cannotYet: tally(waiting.filter((issue) => issue.holds.length > 0).map((issue) => issue.row)),
    reasons: reasonsOf(tally(waiting.flatMap((issue) => issue.holds.slice(0, 1)))),
    own,
  }
}

async function readClock(sql: SQL, rows: Rows, { now, window }: { now: Date; window: NowWindow }) {
  const buckets = nowBuckets(now, window)
  const origin = new Date(now.getTime() - WINDOW_MS[window])
  const [intervals, closed] = await Promise.all([readStateIntervals(sql, { now, origin }), shippedSince(sql, origin)])
  const shipped = new Map<string, number[]>()
  const lastDay: string[] = []
  for (const issue of closed) {
    // an Issue of no project is left out, as the headline's `shipped24h` leaves it
    const row = rows.rowOf(issue.repo)
    if (row === null) continue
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
  sources: Pick<NowSources, 'sql' | 'productsFile'>,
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
    })
  } catch (error) {
    reportLine('warn', `the now read has no week: ${String(error)}`, 'read.now_part_failed', { part: 'week' })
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
      const value = await read()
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

    const [work, queue, clock, lasts] = await Promise.all([
      part('work', now, async () => workOf(await openRead, await rowsRead)),
      part('queue', now, async () => queueOf(await openRead, await rowsRead, await reasonsRead)),
      part(`clock|${window}`, now, async () => readClock(sql, await rowsRead, { now, window })),
      part('lasts', now, async () => {
        const [rows, reasons, productsFile] = await Promise.all([
          rowsRead,
          reasonsRead,
          readProductsFile(sources.productsFile),
        ])
        const runway = await readRunway(sql, { now, queue: reasons, productsFile, seatTable: sources.seatTable })
        return { names: rows.names, ...lastsOf(now, rows, runway) }
      }),
    ])

    const asked = stretch ? await readStretch(sql, { ...stretch, now, rows: rowsRead }) : null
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
    const [limit, broken] = await Promise.all([readNowLimit(sources, rowsRead, now), readNowFaults(sources, now)])
    const rows = await rowsRead.catch(() => null)
    const from = await awayFromOf(sql, since, now)
    // the week is told of up to now: a stretch of hours has none
    const undertakings = stretch ? undefined : await readNowWeek(sources, { now, window, from, rowsRead })
    const longAway = from !== null && now.getTime() - from.getTime() >= NOW_WEEK_AWAY_MS
    const headAndDates = await readHeadAndDates(sources, {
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
    })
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
      buckets: clock.value?.buckets ?? [],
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
