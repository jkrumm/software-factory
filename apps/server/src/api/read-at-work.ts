import { AtWork, ErrorBody, KEPT_READS } from '@software-factory/contract'
import { Elysia } from 'elysia'
import { storedHeard, storedStep } from '../domains/leads/story.ts'
import { freshFor, sharedRun } from '../kernel/fresh-for.ts'
import { readAtWork, readStationSamples } from '../read/at-work.ts'
import { errorResponses } from './errors.ts'
import { polled, screenMode, type ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** How long the Console's ask is served a finished answer: each look asks the host for the merge line. A change it names drops it. */
const AT_WORK_FRESH_MS = 10_000

/** What a station usually takes is a seven-day figure, and the slowest query of the answer. */
const SAMPLES_FRESH_MS = 5 * 60_000

const unavailable = (): Response =>
  Response.json(ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }), {
    status: 503,
  })

type AtWorkDeps = Pick<
  ReadModelDeps,
  'sql' | 'now' | 'seatTable' | 'productsFile' | 'epoch' | 'mergeStandings' | 'remoteLine'
>

/**
 * The one at-work read of a process, for its route and for a chat's work: both show one station for an agent, and its slow
 * sums run once. Null: the read models are not wired.
 */
export const atWorkReader = (deps: AtWorkDeps | undefined) => {
  const clock = deps?.now ?? (() => new Date())
  const samples =
    deps && freshFor(SAMPLES_FRESH_MS, () => readStationSamples(deps.sql, { now: clock(), epoch: deps.epoch }))
  const run = sharedRun(
    async (_key: `at-work|${'poll' | 'fresh'}`) => {
      if (!deps) return null
      return AtWork.parse(
        await readAtWork(deps.sql, {
          now: clock(),
          productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
          seatTable: deps.seatTable,
          samples,
          mergeLine: deps.mergeStandings,
          openStep: storedStep,
          heard: storedHeard,
          remoteLine: deps.remoteLine,
        }),
      )
    },
    { keepMs: AT_WORK_FRESH_MS, keeps: polled.keeps, movedBy: KEPT_READS['at-work'] },
  )
  return Object.assign(run, { samples, lockMarks: deps?.mergeStandings?.lockMarks })
}

export type AtWorkReader = ReturnType<typeof atWorkReader>

/** `GET /v1/at-work`: every agent at work with its station and since when. */
export const readAtWorkRoutes = (run: AtWorkReader) =>
  new Elysia({ prefix: '/v1' }).get(
    '/at-work',
    async ({ request }) => {
      const model = await run(`at-work|${screenMode(request)}`)
      return model ? Response.json(model) : unavailable()
    },
    {
      response: { 200: AtWork, ...errorResponses(400, 503) },
      detail: {
        operationId: 'read.at-work',
        summary:
          'every agent at work: its station (building, checking, reviewing, landing, going_live, unknown) and since when, what it does now in one line (say), what that station usually takes, whether it is long there and whether it is stuck (long, with no command running and its agent silent as long); the changes in their Watch (proving) and those that wait (aside). A work repo change carries no words',
      },
    },
  )
