import { ErrorBody, RoadmapModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import { fileURLToPath } from 'node:url'
import { type QueueReasons } from '../read/flow.ts'
import { readProjectGroups } from '../read/project-groups.ts'
import { readProductsFile, readRoadmap, type RoadmapPlans } from '../read/roadmap.ts'
import type { SeatTable } from '../read/seats.ts'
import { errorResponses } from './errors.ts'

/** The tracked file of this checkout or release: `config/products.json`. */
export const DEFAULT_PRODUCTS_FILE = fileURLToPath(new URL('../../../../config/products.json', import.meta.url))

/** What the roadmap reads from: the database, the plans the planning use case derived, the owner's groups and the products file. */
export interface RoadmapDeps {
  sql: SQL
  /** the plans with each row's state; absent or failing, no plan is open */
  plans?: RoadmapPlans
  /** why each queued Issue stays queued; absent or failing, a queued Issue shows no reason */
  queueReasons?: () => Promise<QueueReasons | null>
  /** the queued Issues in the order they start; absent or failing, the oldest first */
  queueOrder?: () => Promise<readonly string[] | null>
  /** the owner's Herdr groups file; absent or unreadable, every project is in Other */
  projectGroupsFile?: string
  /** the products file; unset, `config/products.json` */
  productsFile?: string
  /** the planned seat of an unstarted Issue, which the horizon's critical path weighs */
  seatTable?: SeatTable
  now?: () => Date
}

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the roadmap is not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

/**
 * `GET /v1/roadmap`, in a plugin of its own so the hot read-models file stays out of the merge. The policy lets the owner,
 * an agent and the read token through (`GET /v1/*`); a work repo is on the answer for none of them. Unbound (the OpenAPI
 * document alone), it answers 503.
 */
export const roadmapRoutes = (deps: RoadmapDeps | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/roadmap',
    async () => {
      if (!deps) return unavailable
      const [queue, queueOrder, groups, productsFile] = await Promise.all([
        deps.queueReasons?.().catch(() => null),
        deps.queueOrder?.().catch(() => null),
        readProjectGroups(deps.projectGroupsFile),
        readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
      ])
      return Response.json(
        RoadmapModel.parse(
          await readRoadmap(deps.sql, {
            now: (deps.now ?? (() => new Date()))(),
            plans: deps.plans ?? (async () => []),
            queue,
            queueOrder,
            groups,
            productsFile,
            seatTable: deps.seatTable,
          }),
        ),
      )
    },
    {
      response: { 200: RoadmapModel, ...errorResponses(503) },
      detail: {
        operationId: 'read.roadmap',
        summary:
          "the roadmap: one row per product, in the owner's Herdr groups, with the strip of its plan rows (done, in work, ready, waiting on the factory or a clock, on you, held), its horizon in days as read horizon gives it, 7 UTC days of planned and upkeep ships, its health, the root wait that holds the most of it and its next row; the products to plan (runs dry or no plan) with why; products with no open row are folded into one entry per group; the fleet is the horizon's figure in all. Work repos are never on it",
      },
    },
  )
