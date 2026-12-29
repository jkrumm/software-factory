import * as z from 'zod'
import { FoldedMember } from './shipped.ts'

/**
 * "Look at" (`GET /v1/look-at`, `readLookAt` of `apps/server/src/read/look-at.ts`): what there is for the owner to check
 * out, by rules in place of a model's choice. At most `LOOK_AT_FIVE` entries, one a plan, and one a version bump.
 */

export const LOOK_AT_FIVE = 5
/** An entry leaves after this many days, opened or not. */
export const LOOK_AT_DAYS = 7
/** How far back a `since` may widen the window after an absence. */
export const LOOK_AT_SINCE_MAX_DAYS = 31
/** A document whose comments were answered stands for this many days after the last answer. */
export const LOOK_AT_ANSWER_DAYS = 3

/**
 * What an entry is: a shipped change to see, a finished plan, what answers him, a new document. The order they are
 * taken in is `readLookAt`'s: a result he can try now comes before the others, one he cannot after them.
 */
export const LOOK_AT_KINDS = ['result', 'plan', 'answer', 'document'] as const
export type LookAtKind = (typeof LOOK_AT_KINDS)[number]

const instant = z.string().refine((text) => !Number.isNaN(Date.parse(text)), 'an ISO instant')

export const LookAtQuery = z.object({
  /** a day or more ago: what came out since then, past the seven days */
  since: instant.optional(),
  /** every entry, newest first (the page), in place of the first five */
  all: z.enum(['true', 'false']).optional(),
  /** what he has looked at in the last seven days, instead of what is new */
  seen: z.enum(['true', 'false']).optional(),
  /** the list as it stood then, rebuilt from what the rows keep now: an answer given again since is not seen at its first time */
  at: instant.optional(),
})
export type LookAtQuery = z.infer<typeof LookAtQuery>

export const LookAtEntry = z
  .strictObject({
    /** what it names: an Issue, a plan or an artifact; `POST /v1/looked` takes the first two */
    id: z.string(),
    kind: z.enum(LOOK_AT_KINDS),
    product: z.string().nullable(),
    plan: z.string().nullable(),
    title: z.string(),
    short: z.string(),
    /** what is new about it, from the record; empty: nothing to say beside the title */
    line: z.string(),
    /** the changes of one version bump that this entry stands for, newest first; absent: itself alone */
    members: z.array(FoldedMember).optional(),
    /** the address of a small picture of it; null: none is kept */
    picture: z.string().nullable(),
    at: z.string().describe('an ISO instant'),
    /** the Console path that opens it */
    address: z.string(),
    /** the running page it shows, when its ship named one */
    look: z.string().nullable(),
    /** he called it not useful; absent: he did not */
    notUseful: z.boolean().optional(),
    /** a document's reading time; null for the others */
    minutes: z.number().int().min(1).nullable(),
  })
  .meta({ id: 'LookAtEntry' })
export type LookAtEntry = z.infer<typeof LookAtEntry>

export const LookAtModel = z
  .strictObject({
    at: z.string().describe('an ISO instant'),
    entries: z.array(LookAtEntry),
    /** how many more are new than the entries listed */
    more: z.number().int().min(0),
    /** the reading time of every new document, listed or not */
    minutes: z.number().int().min(0),
  })
  .meta({ id: 'LookAtModel' })
export type LookAtModel = z.infer<typeof LookAtModel>

/**
 * `POST /v1/looked`: an Issue (its ship), a plan, or a document he clicked in the list. A document's own opened time moves
 * only every ten minutes, so the click is stored here too and the later of the two counts.
 */
export const LookedBody = z.strictObject({ subject: z.string().min(1).max(200) })
export const LookedAnswer = z.strictObject({ subject: z.string(), at: z.string() })

/** `POST /v1/not-useful` and `/v1/not-useful/undo`, both of a result named as `LookedBody` names it. */
export const NotUsefulAnswer = z.strictObject({ subject: z.string(), notUseful: z.boolean() })
