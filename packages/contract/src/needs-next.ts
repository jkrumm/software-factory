import * as z from 'zod'

/**
 * `next` of the owner's list: one short list across kinds, the act that frees the most work first. `items` keeps its own
 * order by kind.
 */

/** More lines than a person holds at once are not "next". */
export const NEEDS_NEXT_MAX = 5

/** In the order that breaks a tie of weight; `planning` is not weighed, its lines are last. */
export const NEED_NEXT_KINDS = [
  'errand',
  'decision',
  'review',
  'gate',
  'comment',
  'switch',
  'pause',
  'planning',
] as const
export type NeedNextKind = (typeof NEED_NEXT_KINDS)[number]

export const NeedNext = z
  .strictObject({
    kind: z.enum(NEED_NEXT_KINDS),
    /** the item's or the setting's id; a planning line's is the product, or the key of a referral to planning */
    ref: z.string(),
    words: z.string(),
    /** what the act frees: plan rows not yet filed and open Issues; a drain and a pause count the Issues they keep out */
    holds: z.strictObject({ rows: z.number().int().min(0), issues: z.number().int().min(0) }),
    /** an ISO timestamp; null for a planning line */
    since: z.string().nullable(),
    /** an Errand's last failure (`NeedItem.tried`); null for everything else */
    tried: z.string().nullable(),
  })
  .meta({ id: 'NeedNext' })
export type NeedNext = z.infer<typeof NeedNext>
