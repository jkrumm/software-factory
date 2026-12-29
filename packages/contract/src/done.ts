import * as z from 'zod'
import { IssueRef } from './planning.ts'
import { UpkeepCounts } from './ship-split.ts'

/**
 * What was done in a fixed window (`GET /v1/done`, `readDone` of `apps/server/src/read/done.ts`). The window is given or
 * defaults to 07:00 yesterday (host time) until now, and the answer echoes it. It reads no visit marker and moves none,
 * so it answers the same on a tablet, in the CLI and in a letter. Shipped is the one meaning of the ship split: closed
 * done or healed, each Issue counted once, as planned work (a plan row's) or as upkeep in one class.
 */

const at = z.string().describe('an ISO instant')

/** `?from=<ISO>&to=<ISO>`: either may be left out (`from` to 07:00 yesterday, `to` to now). */
export const DoneQuery = z.object({
  from: z
    .string()
    .refine((text) => !Number.isNaN(Date.parse(text)), 'an ISO instant')
    .optional(),
  to: z
    .string()
    .refine((text) => !Number.isNaN(Date.parse(text)), 'an ISO instant')
    .optional(),
})
export type DoneQuery = z.infer<typeof DoneQuery>

/** How far back `GET /v1/done?from=` may reach. */
export const DONE_FROM_MAX_DAYS = 31

/** One plan row's Issue that shipped in the window. */
export const DoneLine = z
  .strictObject({
    product: z.string(),
    project: z.string(),
    /** the plan row's key */
    row: z.string(),
    /** the Issue's title; the read token gets a fixed words for a work repo */
    title: z.string(),
    short: z.string(),
    issue: IssueRef,
    at,
  })
  .meta({ id: 'DoneLine' })
export type DoneLine = z.infer<typeof DoneLine>

export const DoneTotals = z
  .strictObject({
    /** closed done or healed: `planned.length` plus `upkeep.count` */
    shipped: z.number().int().min(0),
    /** closed dropped */
    dropped: z.number().int().min(0),
    /** Issues with a regression of their Watch */
    failed: z.number().int().min(0),
  })
  .meta({ id: 'DoneTotals' })
export type DoneTotals = z.infer<typeof DoneTotals>

export const DoneModel = z
  .strictObject({
    at,
    from: at,
    to: at,
    totals: DoneTotals,
    /** the plan rows' Issues that shipped, grouped by product (the products in name order, each in time order) */
    planned: z.array(DoneLine),
    /** every other shipped Issue, as one count with its classes */
    upkeep: z.strictObject({ count: z.number().int().min(0), byClass: UpkeepCounts }),
  })
  .meta({ id: 'DoneModel' })
export type DoneModel = z.infer<typeof DoneModel>
