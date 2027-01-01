import * as z from 'zod'
import { LOST_CAUSES } from './issue-spans.ts'
import { IssueRef } from './planning.ts'

/**
 * How long a change takes until it is live, per product, and where the minutes go (`GET /v1/way`, `readWay` of
 * `apps/server/src/read/way.ts`): the one read of How fast (`/results/fast`). A ship is a closed Issue (done or healed) with a
 * stored `factory.way_time` row; its parts are that row's exclusive seconds. A work repo is in `other`, without a list.
 */

export const WAY_WINDOWS = ['24h', '7d', '30d'] as const
export type WayWindow = (typeof WAY_WINDOWS)[number]

/** The parts of the way, in its order. */
export const WAY_PARTS = ['start', 'owner', 'agent', 'review', 'slot', 'checks', 'github', 'merge', 'live'] as const
export type WayPart = (typeof WAY_PARTS)[number]
/** The parts in which nothing is done: hatched on the page. */
export const WAY_WAITS: readonly WayPart[] = ['start', 'owner', 'slot', 'merge']

/** A product with fewer ships in the window has counts, no median and no parts. */
export const WAY_MIN_SHIPS = 5
export const WAY_LIST_MAX = 20
export const WAY_LOST_LINES = 6

export const WayQuery = z.object({ window: z.enum(WAY_WINDOWS).optional() })
export type WayQuery = z.infer<typeof WayQuery>

const minutes = z.number().min(0)
const count = z.number().int().min(0)
const at = z.string().describe('an ISO instant')

export const WayParts = z.strictObject(
  Object.fromEntries(WAY_PARTS.map((part) => [part, minutes])) as Record<WayPart, typeof minutes>,
)
export type WayParts = z.infer<typeof WayParts>

/** Filed to live over the ships with a live time: the median with what it waited and worked, and the slowest tenth. */
export const WayTimes = z.strictObject({
  median: minutes,
  waited: minutes,
  worked: minutes,
  slowest: minutes,
})
export type WayTimes = z.infer<typeof WayTimes>

/** The quartiles of the minutes from filed to live. */
export const WayQuartiles = z.strictObject({ q1: minutes, median: minutes, q3: minutes })
export type WayQuartiles = z.infer<typeof WayQuartiles>

/** Minutes from filed to live of every ship seen live, shortest first, without names; `live` of them. */
const each = z.array(minutes)

export const WayHead = z.strictObject({
  minutes: each,
  /** null: no ship of the window was seen live */
  quartiles: WayQuartiles.nullable(),
  ships: count,
  /** the ships that were seen live: what the times are read over */
  live: count,
  /** null: no ship of the window was seen live */
  toLive: WayTimes.nullable(),
})
export type WayHead = z.infer<typeof WayHead>

export const WayShip = z.strictObject({
  issue: IssueRef,
  title: z.string(),
  short: z.string(),
  /** filed to live; null: never seen live */
  toLive: minutes.nullable(),
  parts: WayParts,
})
export type WayShip = z.infer<typeof WayShip>

/** One ship of a product that was seen live: its name, how long it took from filed to live, and how much of that was worked. */
export const WayPoint = z.strictObject({ issue: IssueRef, name: z.string(), toLive: minutes, worked: minutes })
export type WayPoint = z.infer<typeof WayPoint>

/** One part of the way over every ship of the window: its minutes in all, the ships that had it and their median. */
export const WayTotal = z.strictObject({ part: z.enum(WAY_PARTS), minutes, changes: count, median: minutes })
export type WayTotal = z.infer<typeof WayTotal>

export const WayLost = z.strictObject({
  cause: z.enum(LOST_CAUSES),
  words: z.string(),
  product: z.string().nullable(),
  ships: count,
  minutes,
  /** the newest repair filed against the cause, open or live; null: none */
  repair: z
    .strictObject({ issue: IssueRef, state: z.enum(['filed', 'building', 'live']), since: at.nullable() })
    .nullable(),
})
export type WayLost = z.infer<typeof WayLost>

export const WayRow = z
  .strictObject({
    /** the product; null: work repos and nothing named */
    product: z.string().nullable(),
    ships: count,
    live: count,
    /** the mean minutes of each part; null under 5 ships */
    parts: WayParts.nullable(),
    /** the parts added up */
    sum: minutes.nullable(),
    /** filed to live, median of the ships seen live */
    median: minutes.nullable(),
    minutes: each,
    /** null: none was seen live */
    quartiles: WayQuartiles.nullable(),
    /** filed to live of the ships seen live, waited and worked; null: none was seen live */
    toLive: WayTimes.nullable(),
    /** every ship seen live, the fastest first; empty for the work repos */
    points: z.array(WayPoint),
    /** whether checks at GitHub stand before the merge or after it */
    gate: z.enum(['before', 'after']).nullable(),
    /** the slowest ships, at most 20 */
    list: z.array(WayShip).max(WAY_LIST_MAX),
    /** this product's largest lost line, whether or not `lost.lines` still holds it; absent from an older server */
    topLost: WayLost.nullable().optional(),
  })
  .meta({ id: 'WayRow' })
export type WayRow = z.infer<typeof WayRow>

export const WayModel = z
  .strictObject({
    at,
    window: z.enum(WAY_WINDOWS),
    /** from when the figures read: the window's start, or the oldest ship the records hold where that is later */
    from: at,
    head: WayHead,
    /** the window of the same length before */
    before: WayHead,
    /** every part of the way over the ships of all products, the longest first */
    parts: z.array(WayTotal),
    /** the longest sum first, the rows without parts after them */
    products: z.array(WayRow),
    other: WayRow.nullable(),
    lost: z.strictObject({
      lines: z.array(WayLost).max(WAY_LOST_LINES),
      /** the lines past the first 6, as one */
      rest: z.strictObject({ lines: count, minutes }),
      minutes,
    }),
  })
  .meta({ id: 'WayModel' })
export type WayModel = z.infer<typeof WayModel>
