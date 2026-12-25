import * as z from 'zod'

const Figure = z.string().trim().min(1).max(120)

/** One figure of a measurement as its lead judged it, stored as given on the `shipped` or `closed` event. */
export const Measurement = z.object({
  figure: Figure,
  before: Figure.optional(),
  target: Figure.optional(),
  now: Figure,
  verdict: z.enum(['met', 'missed', 'unclear']),
})
export type Measurement = z.infer<typeof Measurement>

export const Measured = z
  .array(Measurement)
  .max(10)
  .describe('a JSON array of {figure, before?, target?, now, verdict: met|missed|unclear}, at most 10')

/** What a ship or a close as done of a measurement row answers when it states no figures. */
export const UNMEASURED_NOTICE =
  'measured: this row measures, and no figures are stored: the plan\'s card will read "not measured". A list cannot be added later.'
