import * as z from 'zod'
import { IssueRef } from './planning.ts'

/**
 * The agents that ended: the changes closed that had a lead's attempt, newest first. `GET /v1/ended` (`readEnded` of
 * `apps/server/src/read/ended.ts`) holds the last 24 hours, which the rail and the head count; `GET /v1/ended/days`
 * (`readEndedDays`) pages the last 30, as long as an agent's words are kept, filtered and searched.
 * "Today" is the reader's: a client counts the rows since its own midnight.
 */

export const EndedRow = z
  .strictObject({
    issue: IssueRef,
    number: z.number().int().positive(),
    title: z.string(),
    /** the change's short name, for a client with no room for the title */
    short: z.string(),
    product: z.string(),
    /** the plan's name, else the title of the chat that ordered the change; null: neither */
    from: z.string().nullable(),
    /** the time its lead's turns were open, over all attempts, to the close */
    workedMs: z.number().int().min(0),
    /** when the change closed */
    endedAt: z.string().describe('an ISO instant'),
    outcome: z.enum(['shipped', 'dropped']),
    /** why a dropped change was dropped, in the words of who closed it; null for a shipped one and where none was said */
    reason: z.string().nullable(),
  })
  .meta({ id: 'EndedRow' })
export type EndedRow = z.infer<typeof EndedRow>

export const EndedModel = z
  .strictObject({ at: z.string().describe('an ISO instant'), rows: z.array(EndedRow) })
  .meta({ id: 'EndedModel' })
export type EndedModel = z.infer<typeof EndedModel>

/** How long an agent's words are kept after its change closed: the server drops them then, and a change's agents say until when. */
export const LEADS_KEPT_MS = 30 * 24 * 3_600_000

/** How far back `GET /v1/ended/days` reads: an agent's words are kept as long (`LEADS_KEPT_MS`). */
export const ENDED_DAYS_KEPT = 30
export const ENDED_PAGE = 50

export const EndedDaysQuery = z.object({
  /** the `next` of an earlier page */
  cursor: z
    .string()
    .regex(/^\d{1,16}_\d{1,9}$/)
    .optional(),
  outcome: z.enum(['shipped', 'dropped']).optional(),
  product: z.string().max(200).optional(),
  /** words, each from its start: in the change's title or name, or in one sentence its agent said */
  q: z.string().max(200).optional(),
  /** one day of `days`, `YYYY-MM-DD` in `zone`: `rows` and `next` are that day's alone, the counts stay whole */
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** the reader's IANA time zone, for the days' counts; default the server's */
  zone: z.string().max(64).optional(),
})
export type EndedDaysQuery = z.infer<typeof EndedDaysQuery>

export const EndedDaysModel = z
  .strictObject({
    at: z.string().describe('an ISO instant'),
    rows: z.array(EndedRow),
    /** ask again with this as `cursor`; null: nothing older matches */
    next: z.string().nullable(),
    /** every day that has a match, newest first, in the reader's zone, whole: not only the rows of this page */
    days: z.array(
      z.strictObject({ day: z.string().describe('YYYY-MM-DD'), ended: z.number().int(), dropped: z.number().int() }),
    ),
    /** the dropped ones among what `product` and `q` leave, whatever `outcome` asks */
    dropped: z.number().int().min(0),
    /** the products that ended an agent in the 30 days, for the filter */
    products: z.array(z.string()),
  })
  .meta({ id: 'EndedDaysModel' })
export type EndedDaysModel = z.infer<typeof EndedDaysModel>
