import * as z from 'zod'
import { IssueRef } from './planning.ts'

/**
 * The agents that ended (`GET /v1/ended`, `readEnded` of `apps/server/src/read/ended.ts`): the changes closed in the last
 * 24 hours that had a lead's attempt, newest first. "Today" is the reader's: a client counts the rows since its own midnight.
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
