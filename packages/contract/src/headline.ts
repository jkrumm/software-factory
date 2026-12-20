import * as z from 'zod'

/**
 * The one-sentence headline of the factory (`headlineOf` of `apps/server/src/read/headline.ts`): what shipped, what waits on
 * the owner and what stands behind it, how long the queued work lasts and which products have none. Built once, so the CLI, the screen and the push agree.
 */

/** Where a segment's link goes: the board, Needs you or Capacity. */
export const HEADLINE_TARGETS = ['board', 'needs', 'capacity'] as const
export type HeadlineTarget = (typeof HEADLINE_TARGETS)[number]

export const HeadlinePart = z
  .strictObject({
    text: z.string(),
    target: z.enum(HEADLINE_TARGETS).nullable(),
  })
  .meta({ id: 'HeadlinePart' })
export type HeadlinePart = z.infer<typeof HeadlinePart>

export const Headline = z
  .strictObject({
    /** the parts' texts joined by " · " */
    line: z.string(),
    parts: z.array(HeadlinePart),
  })
  .meta({ id: 'Headline' })
export type Headline = z.infer<typeof Headline>
