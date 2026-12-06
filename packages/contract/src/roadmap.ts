import * as z from 'zod'
import { PRODUCT_HEALTH, type ProductHealthKind } from './product-health.ts'

/**
 * The roadmap: one row per product with its plan strip, horizon and health (`GET /v1/roadmap`, `readRoadmap` of
 * `apps/server/src/read/roadmap.ts`). The board, the headline and the CLI's words for agents read this one answer.
 * Work repos are never on it, for any caller.
 */

const HEALTH_KINDS = Object.keys(PRODUCT_HEALTH) as [ProductHealthKind, ...ProductHealthKind[]]

/**
 * Where each row of a product's plans stands. A row counts once, in the first class that fits: `done` (its Issue closed
 * shipped: done, healed or shipped elsewhere); `inWork` (its Issue is running or checking); `held` (the row is held, or its
 * Issue is held on purpose: a switch, a date, another Issue, a Spec); `onYou` (its Issue waits on a person); `ready` (its
 * Issue is ready, or the row is due to be filed); `waitingFactory` (it waits on another row, a clock, an unknown repo, or
 * its Issue waits on the factory or a clock). A row whose Issue closed without shipping (dropped, cancelled) is in no class:
 * it holds nothing and is not counted. Rows that left the plan file are not in the strip: `plan.done` adds them.
 */
export const RoadmapStrip = z.strictObject({
  done: z.number().int().min(0),
  inWork: z.number().int().min(0),
  ready: z.number().int().min(0),
  waitingFactory: z.number().int().min(0),
  onYou: z.number().int().min(0),
  held: z.number().int().min(0),
})
export type RoadmapStrip = z.infer<typeof RoadmapStrip>

export const RoadmapWeekDay = z.strictObject({
  day: z.string().describe('a UTC day, YYYY-MM-DD'),
  planned: z.number().int().min(0),
  upkeep: z.number().int().min(0),
})
export type RoadmapWeekDay = z.infer<typeof RoadmapWeekDay>

export const RoadmapHorizon = z.strictObject({
  /** days of supply at the planned pace; null when no row is supply */
  days: z.number().min(0).nullable(),
  /** rows in work, ready, or waiting on the factory or a clock; rows behind a person are none */
  supplyRows: z.number().int().min(0),
  /** planned ships a day over the last 7 days */
  plannedPerDay: z.number().min(0),
  /** the horizon is past the top of the bar */
  offScale: z.boolean(),
})
export type RoadmapHorizon = z.infer<typeof RoadmapHorizon>

export const RoadmapProduct = z.strictObject({
  name: z.string(),
  /** the product's repos, then the repos its plan rows file in */
  repos: z.array(z.string()),
  /** the projects whose plan holds the product's open rows */
  homeProjects: z.array(z.string()),
  plan: z.strictObject({
    /** rows shipped, those that left the plan file included */
    done: z.number().int().min(0),
    /** shipped rows and open rows, those that left the plan file included */
    total: z.number().int().min(0),
    /** `done/total` */
    label: z.string(),
    strip: RoadmapStrip,
  }),
  horizon: RoadmapHorizon,
  /** the last 7 UTC days, oldest first */
  week: z.array(RoadmapWeekDay),
  /** Issues shipped in the last 7 days, planned and upkeep */
  shipped7d: z.number().int().min(0),
  /** of those, the ones a plan row made */
  planned7d: z.number().int().min(0),
  /** planned over shipped in the last 7 days; null when nothing shipped */
  plannedShare: z.number().min(0).max(1).nullable(),
  health: z.enum(HEALTH_KINDS),
})
export type RoadmapProduct = z.infer<typeof RoadmapProduct>

/** The products of a group with no open row: counted, named and shipped, not drawn. */
export const RoadmapFolded = z.strictObject({
  count: z.number().int().min(1),
  names: z.array(z.string()),
  shipped7d: z.number().int().min(0),
  planned7d: z.number().int().min(0),
  plannedShare: z.number().min(0).max(1).nullable(),
})
export type RoadmapFolded = z.infer<typeof RoadmapFolded>

export const RoadmapGroup = z.strictObject({
  /** the owner's Herdr group label */
  group: z.string(),
  /** products with an open row, the most open rows first */
  products: z.array(RoadmapProduct),
  folded: RoadmapFolded.nullable(),
})
export type RoadmapGroup = z.infer<typeof RoadmapGroup>

export const RoadmapModel = z
  .strictObject({
    at: z.string().describe('an ISO timestamp'),
    /** the days of supply a plan keeps ready at home and away, and the top of the horizon bar */
    target: z.strictObject({ home: z.number(), away: z.number(), scaleDays: z.number() }),
    /** the products with an open row added together: what the headline reads */
    fleet: z.strictObject({
      supplyRows: z.number().int().min(0),
      plannedPerDay: z.number().min(0),
      days: z.number().min(0).nullable(),
    }),
    /** in the order of the owner's Herdr groups; a group with no product is left out */
    groups: z.array(RoadmapGroup),
  })
  .meta({ id: 'RoadmapModel' })
export type RoadmapModel = z.infer<typeof RoadmapModel>
