import * as z from 'zod'
import { IssueRef } from './planning.ts'
import { REASON_ENDERS } from './reasons.ts'
import { WaitCause, WaitCount, WaitTime } from './wait-cause.ts'

/**
 * What stands in line (`GET /v1/queue`, `factory read queue`): the entries of admission's newest look in its order, each
 * with every reason it has and what ends the first. The read never takes a look of its own.
 */

const at = z.iso.datetime()
const count = z.number().int().min(0)

/** The product name the work repos and the Issues of no known project are listed under. */
export const OTHER_WORK = 'Other work'

export const QueueListQuery = z.object({
  /** only this product's entries */
  product: z.string().min(1).max(200).optional(),
  /** only the entries whose first reason is this kind */
  reason: z.string().min(1).max(64).optional(),
  /** at most this many entries, in the look's order */
  limit: z.coerce.number().int().min(1).max(1000).optional(),
})
export type QueueListQuery = z.infer<typeof QueueListQuery>

export const QueueListReason = z.strictObject({
  kind: z.string(),
  /** the limit's name */
  words: z.string(),
  /** what admission said, with its numbers; empty where a work repo's words are kept back */
  message: z.string(),
  /** when a reading says it may end */
  opensAt: at.nullable(),
  /** what a wait for a time waits for, as fields (`waitTimeWords`); absent: `message` is all there is */
  cause: WaitTime.optional(),
})
export type QueueListReason = z.infer<typeof QueueListReason>

export const QueueListEnds = z.strictObject({
  by: z.enum(REASON_ENDERS),
  words: z.string(),
})
export type QueueListEnds = z.infer<typeof QueueListEnds>

export const QueueListEntry = z.strictObject({
  /** its place in the look, from 1 */
  place: z.number().int().positive(),
  issue: IssueRef,
  title: z.string(),
  short: z.string(),
  product: z.string(),
  /** the plan's name; null: no plan */
  plan: z.string().nullable(),
  size: z.enum(['small', 'medium', 'large']).nullable(),
  /** since when it has been queued */
  since: at,
  /** why it waits, as data; one that can start waits for room */
  waitCause: WaitCause,
  /** only the machine, an account or the pace of starts keeps it from an agent */
  canStart: z.boolean(),
  /** it goes before every plan rank by the rules alone: the fix of a red line, or a built change that waits to land */
  first: z.enum(['fix', 'landing']).nullable(),
  /** the open `queue next` entry; `why` is empty where a work repo's words are kept back */
  next: z.strictObject({ at, auto: z.boolean(), why: z.string() }).nullable(),
  /** every reason that holds it, the first first; empty: nothing was found */
  reasons: z.array(QueueListReason),
  /** what ends the first reason; null: no reason */
  ends: QueueListEnds.nullable(),
  /** the change that must be live first, of a wait on another change; null: none, or it is not named */
  waitsOn: z.strictObject({ issue: IssueRef, title: z.string(), short: z.string() }).nullable(),
  /** who paused its product or plan, and since when */
  pause: z.strictObject({ by: z.string(), since: at }).nullable(),
})
export type QueueListEntry = z.infer<typeof QueueListEntry>

export const QueueListModel = z
  .strictObject({
    at,
    /** `old`: the newest look is more than ten minutes old; `unread`: no look since the server started */
    look: z.strictObject({ state: z.enum(['ok', 'old', 'unread']), readAt: at.nullable() }),
    /** over the whole queue, as `GET /v1/now` counts it; null: unread */
    counts: z.strictObject({ queued: count, canStart: count, cannotYet: count }).nullable(),
    /** over the whole queue, the causes by kind and by who ends them; null: unread */
    waits: z.array(WaitCount).nullable(),
    /** the products with something queued, by name; unfiltered */
    products: z.array(z.string()),
    /** the cannot-yet entries the filters leave, by first reason, the largest first */
    groups: z.array(z.strictObject({ kind: z.string(), words: z.string(), ends: QueueListEnds, count })),
    /** how many entries the filters leave, before `limit` */
    matched: count,
    /** null: unread, never an empty list */
    entries: z.array(QueueListEntry).nullable(),
  })
  .meta({ id: 'QueueListModel' })
export type QueueListModel = z.infer<typeof QueueListModel>
