import * as z from 'zod'
import { issuesMessage, parseYamlText } from './plan-file.ts'
import { LaterWindow, PlanName, PlanRef } from './plan-folder.ts'

/**
 * An initiative as a file: `docs/roadmap/<slug>.md` in its home repo, the ordered list of plans toward one outcome. A subpath
 * export (`@software-factory/contract/roadmap-file`), shared by the CLI's check and the server's reader.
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
    .max(12)
    .refine((refs) => new Set(refs).size === refs.length, 'names each plan once'),
})
export type RoadmapFront = z.output<typeof RoadmapFront>

export type RoadmapMdParse = { ok: true; front: RoadmapFront; body: string } | { ok: false; message: string }

/** An initiative file: YAML frontmatter between `---` lines, then the body. */
export function parseRoadmapMd(text: string): RoadmapMdParse {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text)
  if (!match) return { ok: false, message: 'an initiative file starts with a frontmatter between two --- lines' }
  const read = parseYamlText(match[1] ?? '')
  if (!read.ok) return { ok: false, message: read.message }
  const parsed = RoadmapFront.safeParse(read.value)
  if (!parsed.success) return { ok: false, message: issuesMessage(parsed.error) }
  return { ok: true, front: parsed.data, body: match[2] ?? '' }
}
