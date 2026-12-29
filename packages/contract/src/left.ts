import * as z from 'zod'

/** `GET /v1/left` (`read left`): what a plan, an Issue or a chat left, read from the record each time, nothing copied. */

export const LEFT_PICTURES = 6

export const LeftQuery = z.object({
  plan: z.string().min(1).max(300).optional().describe('<project>/<plan>'),
  issue: z.string().min(1).max(40).optional().describe('an Issue, N or issue_N'),
  chat: z.coerce.number().int().min(1).optional().describe('a chat: its plans and what its agent wrote'),
})
export type LeftQuery = z.infer<typeof LeftQuery>

export const LeftPicture = z.strictObject({
  issue: z.string(),
  title: z.string(),
  short: z.string(),
  at: z.string().describe('the ship that carries it, an ISO timestamp'),
})

export const LeftPage = z.strictObject({
  url: z.string(),
  /** null: the ship did not say */
  tried: z.enum(['live', 'tested']).nullable(),
  issue: z.string(),
})

export const LeftDocument = z.strictObject({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['concept', 'spec', 'report']),
  minutes: z.number().int().describe('to read it: its words over 220, at least 1'),
  at: z.string(),
})

export const LeftPlan = z.strictObject({
  plan: z.string().describe('<project>/<plan>'),
  name: z.string(),
  state: z.enum(['later', 'over', 'proving', 'building', 'waiting']),
  built: z.number().int(),
  total: z.number().int(),
  /** the stored figures of its measurement rows, by verdict */
  figures: z.strictObject({ met: z.number().int(), missed: z.number().int(), unclear: z.number().int() }),
})

export const LeftPull = z.strictObject({
  number: z.number().int(),
  /** null: the repo's address on the web is not known */
  url: z.string().nullable(),
  issue: z.string(),
})

export const LeftRest = z.strictObject({ kind: z.enum(['errand', 'decision']), issue: z.string(), text: z.string() })

export const LeftModel = z
  .strictObject({
    /** newest first, at most ${LEFT_PICTURES}; only those whose file is still kept */
    pictures: z.array(LeftPicture).max(LEFT_PICTURES),
    /** addresses to open, each once; the Issues that ship something visible first */
    pages: z.array(LeftPage),
    documents: z.array(LeftDocument),
    plans: z.array(LeftPlan),
    pulls: z.array(LeftPull),
    /** open Errands and Decisions of the Issues: what is left for him */
    rest: z.array(LeftRest),
    /** for a row of a list: every one of each kind, not only those listed */
    counts: z.strictObject({ pictures: z.number().int(), pages: z.number().int(), documents: z.number().int() }),
  })
  .meta({ id: 'LeftModel' })
export type LeftModel = z.infer<typeof LeftModel>
export type LeftDocument = z.infer<typeof LeftDocument>
export type LeftPlan = z.infer<typeof LeftPlan>

export const emptyLeft = (): LeftModel => ({
  pictures: [],
  pages: [],
  documents: [],
  plans: [],
  pulls: [],
  rest: [],
  counts: { pictures: 0, pages: 0, documents: 0 },
})
