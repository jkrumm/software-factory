import {
  ErrorBody,
  FLOW_LISTS,
  FlowListModel,
  FlowMapModel,
  FlowMapQuery,
  type FlowMapWindow,
  JUDGING_LOOPS,
  StandingAgentModel,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { SQL } from 'bun'
import { z } from 'zod'
import { postgresTeamStore } from '../adapters/postgres/team-store.ts'
import { memberShifts, memberStanding } from '../app/flow-map-members.ts'
import { sharedRun } from '../kernel/fresh-for.ts'
import { CHARTER_DIR, readCharters, readFlowList, readFlowMap, readWordsFilter } from '../read/flow-map.ts'
import { readWrites } from '../read/team.ts'
import { errorResponses } from './errors.ts'
import type { LoopsApi } from './loops.ts'
import type { AtWorkReader } from './read-at-work.ts'
import { screenMode, type ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** How long one answer is kept: under the page's pace (`NOW_GAP_MS`), so a read after a change never gets the answer from before it. */
const FLOW_MAP_FRESH_MS = 750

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

const unavailable = (): Response =>
  Response.json(ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }), {
    status: 503,
  })

/** One standing agent from near: a member's shifts and charter, a loop's last pass; null for a name that is neither. */
export async function readStanding(
  sql: SQL,
  id: string,
  loops: LoopsApi,
  now: Date,
): Promise<StandingAgentModel | null> {
  const head = { at: now.toISOString(), id }
  const words = await readWordsFilter(sql)
  const loop = Object.hasOwn(JUDGING_LOOPS, id) ? loops.view().find((view) => view.name === id) : undefined
  if (loop) {
    const { lastPassAt: at, lastSummary: text } = loop
    return { ...head, shifts: at === null ? [] : [{ at, text: text === null ? null : words(text) }], charter: null }
  }
  const [charters, events] = await Promise.all([readCharters(CHARTER_DIR), postgresTeamStore(sql).events()])
  const charter = charters.find((one) => one.id === id)
  return charter ? { ...head, shifts: memberShifts(id, events, words), charter: charter.text } : null
}

/** `GET /v1/flow-map`: how work comes in, where it stands and which standing agent acts on it. */
export const readFlowMapRoutes = (
  deps: ReadModelDeps | undefined,
  loops: LoopsApi | undefined,
  /** the agents at work and the station samples are the at-work read's own: one reading serves both */
  atWork: AtWorkReader,
) => {
  const clock = deps?.now ?? (() => new Date())
  const { samples } = atWork
  const run = sharedRun(
    async (key: `${FlowMapWindow}|${'poll' | 'fresh'}`) => {
      if (!deps || !loops) return null
      const [window, mode] = key.split('|') as [FlowMapWindow, 'poll' | 'fresh']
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
          atWork: () => atWork(`at-work|${mode}`),
          members: flowMembers(deps.sql, deps.teamMembers ?? []),
        }),
      )
    },
    { keepMs: FLOW_MAP_FRESH_MS },
  )
  return new Elysia({ prefix: '/v1' })
    .get(
      '/flow-map',
      async ({ query, request }) => {
        const model = await run(`${query.window ?? '24h'}|${screenMode(request)}`)
        return model ? Response.json(model) : unavailable()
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
    .get(
      '/flow-map/list/:of',
      async ({ params, query }) => {
        if (!deps) return unavailable()
        const { sql, dataDir } = deps
        const productsFile = deps.productsFile ?? DEFAULT_PRODUCTS_FILE
        const window = query.window ?? '24h'
        const list = await readFlowList(sql, { now: clock(), window, productsFile, dataDir, of: params.of })
        return Response.json(FlowListModel.parse(list))
      },
      {
        params: z.object({ of: z.enum(FLOW_LISTS) }),
        query: FlowMapQuery,
        response: { 200: FlowListModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.flow-list',
          // the Console's: a sheet of the Flow room
          'x-cli': { hidden: true },
          summary: `the list behind one count of the flow map, newest first: ${FLOW_LISTS.join(', ')}. A work repo is in the count alone`,
        },
      },
    )
    .get(
      '/flow-map/standing/:id',
      async ({ params }) => {
        if (!deps || !loops) return unavailable()
        const agent = await readStanding(deps.sql, params.id, loops, clock())
        if (agent) return Response.json(StandingAgentModel.parse(agent))
        return Response.json(ErrorBody.parse({ error: `no standing agent ${params.id}`, code: 'not_found' }), {
          status: 404,
        })
      },
      {
        params: z.object({ id: z.string() }),
        response: { 200: StandingAgentModel, ...errorResponses(404, 503) },
        detail: {
          operationId: 'read.standing-agent',
          'x-cli': { hidden: true },
          summary: "one team member's last shifts and its charter, or a judging loop's last pass",
        },
      },
    )
}
