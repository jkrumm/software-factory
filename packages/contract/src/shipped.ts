import * as z from 'zod'
import { IssueRef } from './planning.ts'
import { SEEN_BY } from './seen-by.ts'
import { SeenCounts } from './ship-split.ts'

/**
 * What shipped in a window, as a list (`GET /v1/shipped`, `readShipped` of `apps/server/src/read/shipped.ts`): the one read of
 * it, which the Shipped page asks and a product's page or a chat asks with a filter. Shipped is the now read's: closed done
 * or healed, a project the factory knows. A work repo's changes are one count, without words.
 */

/** Who the list names first: what a person can see. `nobody` is no line unless it is asked for. */
export const SHIPPED_ORDER = ['others', 'him', 'library', 'notSaid', 'agents'] as const
export const SHIPPED_GROUPS = [...SHIPPED_ORDER, 'nobody'] as const
export type ShippedGroup = (typeof SHIPPED_GROUPS)[number]

export const SHIPPED_PAGE = 200
/** How far back `GET /v1/shipped?from=` may reach. */
export const SHIPPED_FROM_MAX_DAYS = 31

const instant = z.string().refine((text) => !Number.isNaN(Date.parse(text)), 'an ISO instant')

export const ShippedQuery = z.object({
  from: instant.optional(),
  to: instant.optional(),
  product: z.string().min(1).optional(),
  seenBy: z.enum(SHIPPED_GROUPS).optional(),
  cursor: z.string().min(1).optional(),
})
export type ShippedQuery = z.infer<typeof ShippedQuery>

const at = z.string().describe('an ISO instant')
const count = z.number().int().min(0)

export const ShippedLine = z
  .strictObject({
    issue: IssueRef,
    title: z.string(),
    product: z.string(),
    project: z.string(),
    /** the plan it came from; null: none */
    plan: z.string().nullable(),
    /** who can see it; null: not said */
    seenBy: z.enum(SEEN_BY).nullable(),
    /** the address to look at it; null: none was named */
    look: z.string().nullable(),
    /** a picture of it is kept (`GET /v1/issues/:id/picture`) */
    picture: z.boolean(),
    at,
  })
  .meta({ id: 'ShippedLine' })
export type ShippedLine = z.infer<typeof ShippedLine>

export const ShippedModel = z
  .strictObject({
    at,
    from: at,
    to: at,
    /** every shipped change of the window and product: the counts plus `otherWork` */
    total: count,
    /** by who sees them, whatever `seenBy` filters the lines to */
    counts: SeenCounts,
    /** the changes of work repos, one count */
    otherWork: count,
    /** closed dropped in the window */
    dropped: count,
    /** the products with a shipped change in the window, whatever `product` filters to */
    products: z.array(z.string()),
    /** in the order of `SHIPPED_ORDER`, in each the newest first */
    lines: z.array(ShippedLine).max(SHIPPED_PAGE),
    /** pass it as `cursor` for the lines after these; null: none */
    next: z.string().nullable(),
  })
  .meta({ id: 'ShippedModel' })
export type ShippedModel = z.infer<typeof ShippedModel>
