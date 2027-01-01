import * as z from 'zod'
import { NOW_WINDOWS } from './now.ts'
import { IssueRef } from './planning.ts'
import { SEEN_BY } from './seen-by.ts'
import { SeenCounts } from './ship-split.ts'
import { ThreadNumber } from './threads.ts'

/**
 * What shipped in a window, as a list (`GET /v1/shipped`, `readShipped` of `apps/server/src/read/shipped.ts`): the one read of
 * it, which What came out (`/results`) asks and a product's page or a chat asks with a filter. Shipped is the now read's: closed done
 * or healed, a project the factory knows. A work repo's changes are one count, without words.
 */

/** Who the list names first: what a person can see. `nobody` is no line unless it is asked for. */
export const SHIPPED_ORDER = ['others', 'him', 'library', 'notSaid', 'agents'] as const
export const SHIPPED_GROUPS = [...SHIPPED_ORDER, 'nobody'] as const
export type ShippedGroup = (typeof SHIPPED_GROUPS)[number]

/** `person`: what others or the owner can see; `unchecked`: what its ship did not try on the running product. */
export const SHIPPED_FILTERS = [...SHIPPED_GROUPS, 'person', 'unchecked', 'all'] as const
export type ShippedFilter = (typeof SHIPPED_FILTERS)[number]

export const SHIPPED_PAGE = 200
/** How far back `GET /v1/shipped?from=` may reach. */
export const SHIPPED_FROM_MAX_DAYS = 31

const instant = z.string().refine((text) => !Number.isNaN(Date.parse(text)), 'an ISO instant')

export const ShippedQuery = z.object({
  /** the window that ends now, instead of `from`; not both */
  window: z.enum(NOW_WINDOWS).optional(),
  from: instant.optional(),
  to: instant.optional(),
  product: z.string().min(1).optional(),
  seenBy: z.enum(SHIPPED_FILTERS).optional(),
  /** words of the title, any case: the lines are filtered, the counts are not */
  q: z.string().min(1).max(200).optional(),
  /** `newest`: by time alone, not by who sees them */
  order: z.enum(['newest']).optional(),
  cursor: z.string().min(1).optional(),
  /** a chat: the shipped changes of its plans and of the Issues it filed that show a picture or an address, newest first */
  thread: ThreadNumber.optional(),
  /** `picture`: within a group, the changes a picture is kept of come first */
  first: z.enum(['picture']).optional(),
  /** `dropped`: the lines are the changes closed dropped, newest first, each with why as its `line`; not with `seenBy`, `thread` or `first` */
  outcome: z.enum(['dropped']).optional(),
})
export type ShippedQuery = z.infer<typeof ShippedQuery>

const at = z.string().describe('an ISO instant')
const count = z.number().int().min(0)

/** One change of an entry that stands for the same version bump in several places. */
export const FoldedMember = z
  .strictObject({
    issue: IssueRef,
    /** null: of no product */
    product: z.string().nullable(),
    /** the address to look at it; null: none was named */
    look: z.string().nullable(),
    at: z.string().describe('an ISO instant'),
  })
  .meta({ id: 'FoldedMember' })
export type FoldedMember = z.infer<typeof FoldedMember>

export const ShippedLine = z
  .strictObject({
    /** of several members, the one that stands for them */
    issue: IssueRef,
    title: z.string(),
    short: z.string(),
    /** the changes of one version bump that this line stands for, newest first; absent: itself alone */
    members: z.array(FoldedMember).optional(),
    /** empty: its members are of several products */
    product: z.string(),
    project: z.string(),
    /** the plan it came from; null: none */
    plan: z.string().nullable(),
    /** the same plan as `<project>/<plan>`, the project that holds it, which need not be the one the change is in */
    planRef: z.string().nullable(),
    /** who can see it; null: not said */
    seenBy: z.enum(SEEN_BY).nullable(),
    /** the address to look at it; null: none was named */
    look: z.string().nullable(),
    /** a picture of it is kept (`GET /v1/issues/:id/picture`) */
    picture: z.boolean(),
    /** a ship named a picture and it is no longer kept */
    pictureGone: z.boolean(),
    /** what there is now, in the ship's sentence; empty where it said none or only the title */
    line: z.string(),
    /** he called it not useful; absent: he did not */
    notUseful: z.boolean().optional(),
    /** where it runs, in the ship's words; null: not said */
    live: z.string().nullable(),
    /** whether its lead tried it in use; null: not said */
    tried: z.enum(['live', 'tested']).nullable(),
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
    /** of the changes counted in `counts`, those not tried on the running product; absent from an older server */
    unchecked: count.optional(),
    /** closed dropped in the window: with `outcome=dropped` the lines' changes (a fold's members) plus `droppedWork` */
    dropped: count,
    /** the dropped changes of work repos, which have no line */
    droppedWork: count,
    /** of `dropped`, those no lead worked on: the Ended page lists none of them; absent from an older server */
    droppedUnled: count.optional(),
    /** the products with a shipped change in the window, whatever `product` filters to */
    products: z.array(z.string()),
    /** in the order of `SHIPPED_ORDER`, in each the newest first; with `outcome=dropped` the dropped ones, newest first */
    lines: z.array(ShippedLine).max(SHIPPED_PAGE),
    /** when the newest change of the window and product shipped, listed or not; null: none; absent from an older server */
    newestAt: at.nullable().optional(),
    /** pass it as `cursor` for the lines after these; null: none */
    next: z.string().nullable(),
  })
  .meta({ id: 'ShippedModel' })
export type ShippedModel = z.infer<typeof ShippedModel>
