import {
  BottleneckModel,
  BottleneckQuery,
  ErrorBody,
  hourOfKey,
  KEPT_READS,
  LimitHourKey,
  LimitNowReply,
  NOW_STRETCH_MAX_DAYS,
  PUSHED_NOW_WINDOW,
  NowModel,
  NowQuery,
  type NowWindow,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import { bottleneck } from '../app/bottleneck.ts'
import { limitCure } from '../app/next-cure.ts'
import { DEFAULT_CI_CAP_JOBS } from '../kernel/hosted-ci.ts'
import { sharedRun } from '../kernel/fresh-for.ts'
import { readLimitNow } from '../read/limit-now.ts'
import { readProductRows } from '../read/product-rows.ts'
import { nowReader } from '../read/now.ts'
import { errorResponses } from './errors.ts'
import { productPlacesRoutes } from './read-product-places.ts'
import { wayRoutes } from './read-way.ts'
import { readFaults } from '../read/faults.ts'
import { faultSources, polled, screenMode, type ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** How long a poll is served a finished answer; never an older one, as the pulse's polls may be: its parts would say `ok` over figures minutes old. */
const NOW_FRESH_MS = 15_000
/** How long the slow parts of a poll's answer are kept (`NowSources.slow`): means over hours, to which a minute adds nothing. */
const SLOW_FRESH_MS = 60_000

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

/** Why a stretch is refused; null: none is asked, or one that can be read. */
function stretchRefusal(from: string | undefined, to: string | undefined, now: Date): string | null {
  if (from === undefined && to === undefined) return null
  if (from === undefined || to === undefined) return 'from and to: both or neither'
  if (Date.parse(from) >= Math.min(Date.parse(to), now.getTime())) return 'from: an instant before to and before now'
  if (Date.parse(from) < now.getTime() - NOW_STRETCH_MAX_DAYS * 86_400_000)
    return `from: at most ${NOW_STRETCH_MAX_DAYS} days back`
  return null
}

type NowDeps = Pick<
  ReadModelDeps,
  | 'sql'
  | 'now'
  | 'queueReasons'
  | 'seatTable'
  | 'productsFile'
  | 'accounts'
  | 'loops'
  | 'stepHostReadings'
  | 'ciCapJobs'
  | 'mergeLines'
>

/**
 * The one now read of a process, for its route and for the change stream: its slow sums run once. Null: the read models
 * are not wired.
 */
export const nowRunner = (deps: NowDeps | undefined) => {
  const reads = new Map<string, () => Promise<unknown>>()
  const keptSlow = sharedRun(async (key: string) => reads.get(key)?.(), {
    keepMs: SLOW_FRESH_MS,
    afterWritesOnly: true,
  })
  const slow = <T>(key: string, fresh: () => Promise<T>): Promise<T> => {
    reads.set(key, fresh)
    return keptSlow(key) as Promise<T>
  }
  const sources = deps && {
    ...deps,
    productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
    faults: (now: Date) => readFaults(faultSources(deps), now),
    seriesHosts: async () => (await deps.stepHostReadings?.()) ?? [],
  }
  const reader = sources && {
    poll: nowReader({ ...sources, slow }),
    fresh: nowReader(sources),
  }
  return sharedRun(
    async (key: `${NowWindow}|${string}|${string}|${string}|${'poll' | 'fresh'}`) => {
      if (!deps || !reader) return null
      const [window, since, from, to, mode] = key.split('|') as [NowWindow, string, string, string, 'poll' | 'fresh']
      const now = (deps.now ?? (() => new Date()))()
      // a stretch that reaches into the running hour ends at the reading
      const stretch = from ? { from: new Date(from), to: new Date(Math.min(Date.parse(to), now.getTime())) } : undefined
      return NowModel.parse(
        await reader[mode]({
          now,
          window,
          ...(since ? { since: new Date(since) } : {}),
          ...(stretch ? { stretch } : {}),
        }),
      )
    },
    { keepMs: NOW_FRESH_MS, keeps: polled.keeps, movedBy: KEPT_READS.now },
  )
}

export type NowRunner = ReturnType<typeof nowRunner>

/** The key of the answer the change stream carries: the last day, no absence and no stretch. */
export const PUSHED_NOW = `${PUSHED_NOW_WINDOW}||||poll` as const

/** `GET /v1/now`: the one read of the Factory card, the Overview and its rooms, kept for polls for 15 seconds; `GET /v1/limit`: its limit alone. */
export const readNowRoutes = (deps: NowDeps | undefined, run: NowRunner) => {
  const app = new Elysia({ prefix: '/v1' }).get(
    '/limit',
    async () => {
      if (!deps) return unavailable
      const rows = await readProductRows(deps.sql, deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
      const now = (deps.now ?? (() => new Date()))()
      const limit = await readLimitNow(deps.sql, now, { productOf: (project) => rows.rowOf(project) || null })
      // a work repo and an unknown one have no row: their Issues are not named
      const cure = await limitCure(deps.sql, now, (repo) => Boolean(rows.rowOf(repo)))
      return Response.json(LimitNowReply.parse({ at: now.toISOString(), limit, ...cure }))
    },
    {
      response: { 200: LimitNowReply, ...errorResponses(503) },
      detail: {
        operationId: 'read.limit',
        summary:
          'what holds the factory back now: the figures that prove it, what would hold it back next, since when and when it was looked at; and the Issue that cures it (cure: none when no repair is written yet)',
      },
    },
  )
  const rooms = app.use(wayRoutes(deps).use(productPlacesRoutes(deps))).get(
    '/bottleneck',
    async ({ query }) => {
      if (!deps) return unavailable
      const now = (deps.now ?? (() => new Date()))()
      const rows = await readProductRows(deps.sql, deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
      const hour = query.at === undefined ? null : hourOfKey(LimitHourKey.parse(query.at))
      const ciCap = deps.ciCapJobs ?? DEFAULT_CI_CAP_JOBS
      return Response.json(
        BottleneckModel.parse(await bottleneck({ sql: deps.sql, rows, ciCap, mergeLines: deps.mergeLines }, now, hour)),
      )
    },
    {
      query: BottleneckQuery.extend({ at: LimitHourKey.optional() }),
      response: { 200: BottleneckModel, ...errorResponses(400, 422, 503) },
      detail: {
        operationId: 'read.bottleneck',
        summary:
          'the room behind the limit, of this minute or of an hour (at): who uses it, the other limits, what held, what was tried and its cure',
        'x-cli': { hidden: true },
      },
    },
  )
  return rooms.get(
    '/now',
    async ({ query, request }) => {
      const { from, to } = query
      const refused = stretchRefusal(from, to, (deps?.now ?? (() => new Date()))())
      if (refused) return Response.json(ErrorBody.parse({ error: refused, code: 'invalid_window' }), { status: 422 })
      const model = await run(
        `${query.window ?? '24h'}|${query.since ?? ''}|${from ?? ''}|${to ?? ''}|${screenMode(request)}`,
      )
      return model ? Response.json(model) : unavailable
    },
    {
      query: NowQuery,
      response: { 200: NowModel, ...errorResponses(400, 422, 503) },
      detail: {
        operationId: 'read.now',
        summary:
          'the factory now, in one definition per word: at work, proving, queued (can start, cannot yet by reason), shipped and how long the work lasts, over 24h (default), 7d, 14d or 30d in buckets (the day also in points every 20 minutes, 7 and 14 days every 3 hours, with the load and checks of each machine, in `series`), and the same per product with the reason that holds most of its queue; work repos are one unnamed sum, and rows add up to the head. Each part says when it was read and whether it is old or failed. With `from` and `to` (both, at most 31 days back) the head, counts and product rows are of that stretch: ships in it, means of at work, proving and queued, and its outages in `stretch.broke`',
      },
    },
  )
}
