import { ErrorBody, FlowMapModel, FlowMapQuery, type FlowMapWindow } from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { SQL } from 'bun'
import { postgresTeamStore } from '../adapters/postgres/team-store.ts'
import { memberStanding } from '../app/flow-map-members.ts'
import { freshFor, sharedRun } from '../kernel/fresh-for.ts'
import { readStationSamples } from '../read/at-work.ts'
import { CHARTER_DIR, readCharters, readFlowMap } from '../read/flow-map.ts'
import { readWrites } from '../read/team.ts'
import { errorResponses } from './errors.ts'
import type { LoopsApi } from './loops.ts'
import type { ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** How long one answer is kept: the page polls it. */
const FLOW_MAP_FRESH_MS = 5_000

/** What a station usually takes is a seven-day figure, and the slowest query of the answer. */
const SAMPLES_FRESH_MS = 5 * 60_000

/** Every charter's member over the window, from the record. */
export const flowMembers =
  (sql: SQL, running: readonly string[]) =>
  async (window: { from: Date; now: Date }, words: (text: string) => string | null) => {
    const [charters, events, writes] = await Promise.all([
      readCharters(CHARTER_DIR),
      postgresTeamStore(sql).events(),
      readWrites(sql, window.from),
    ])
    return charters.map((charter) => memberStanding(charter, { events, writes, running, ...window }, words))
  }

/** `GET /v1/flow-map`: how work comes in, where it stands and which standing agent acts on it. */
export const readFlowMapRoutes = (deps: ReadModelDeps | undefined, loops: LoopsApi | undefined) => {
  const clock = deps?.now ?? (() => new Date())
  const samples =
    deps && freshFor(SAMPLES_FRESH_MS, () => readStationSamples(deps.sql, { now: clock(), epoch: deps.epoch }))
  const run = sharedRun(
    async (window: FlowMapWindow) => {
      if (!deps || !loops) return null
      return FlowMapModel.parse(
        await readFlowMap(deps.sql, {
          now: clock(),
          window,
          productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
          queueReasons: deps.queueReasons,
          seatTable: deps.seatTable,
          epoch: deps.epoch,
          mergeLine: deps.mergeStandings,
          loops: () => loops.view(),
          dataDir: deps.dataDir,
          samples,
          members: flowMembers(deps.sql, deps.teamMembers ?? []),
        }),
      )
    },
    { keepMs: FLOW_MAP_FRESH_MS },
  )
  return new Elysia({ prefix: '/v1' }).get(
    '/flow-map',
    async ({ query }) => {
      const model = await run(query.window ?? '24h')
      return model
        ? Response.json(model)
        : Response.json(
            ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }),
            {
              status: 503,
            },
          )
    },
    {
      query: FlowMapQuery,
      response: { 200: FlowMapModel, ...errorResponses(400, 422, 503) },
      detail: {
        operationId: 'read.flow-map',
        summary:
          'how work came in over the last 24 hours or 7 days (--window 24h|7d) by source, where each change stands by station with the jam, the last 50 moves, what came back, and every team member and judging loop with its state, last line and next run. A work repo is in the counts alone',
      },
    },
  )
}
