import * as z from 'zod'
import { type FrontmatterParse, LaterWindow, parseFrontmatter, PlanName, PlanRef } from './plan-folder.ts'

/**
 * An initiative as a file: `docs/roadmap/<slug>.md` in its home repo, the ordered list of plans toward one outcome. A subpath
 * export (`@software-factory/contract/roadmap-file`); its readers are the CLI's check and the server's sync.
 */

/** The frontmatter of an initiative file; its body is free text. */
export const RoadmapFront = z.strictObject({
  name: PlanName,
  /** what is true once every plan of it is built */
  outcome: z.string().trim().min(1).max(200),
  /** the months it aims at: a target, never a gate */
  window: LaterWindow.optional(),
  /** its plans, first to last */
  plans: z
    .array(PlanRef)
    .min(2)
    .max(200)
    .refine((refs) => new Set(refs).size === refs.length, 'names each plan once'),
})
export type RoadmapFront = z.output<typeof RoadmapFront>

export type RoadmapMdParse = FrontmatterParse<RoadmapFront>

/** An initiative file: its frontmatter, then the body. */
export const parseRoadmapMd = (text: string): RoadmapMdParse =>
  parseFrontmatter(text, RoadmapFront, 'an initiative file')
