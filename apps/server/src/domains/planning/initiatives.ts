import { parseRoadmapMd } from '@software-factory/contract/roadmap-file'
import { cleanMessage, type PlanFolderFile, refusedByStore } from './folder.ts'
import type { InitiativeRecord } from './plan-tables.ts'

/**
 * The initiative files (`docs/roadmap/<slug>.md`) of a repo's default branch as the rows to store. Pure, as the plan folder:
 * each file is parsed alone, so a broken one marks its own row and nothing else.
 */

export const ROADMAP_FOLDER = 'docs/roadmap'

/** A file name that is an initiative's; any other `.md` there has no row (`factory plan check` refuses it). */
const SLUG_FILE = /^([a-z0-9][a-z0-9-]*)\.md$/

export const initiativePath = (slug: string): string => `${ROADMAP_FOLDER}/${slug}.md`

export function syncedInitiatives(input: {
  project: string
  files: readonly PlanFolderFile[]
  stored: readonly InitiativeRecord[]
  stamp: { commit: string; syncedAt: Date }
}): {
  /** the initiatives to write */
  initiatives: InitiativeRecord[]
  /** ids of stored initiatives whose file is gone */
  removed: string[]
} {
  const { project, files, stamp } = input
  const stored = new Map(input.stored.map((initiative) => [initiative.slug, initiative]))
  const initiatives: InitiativeRecord[] = []
  const listed = new Set<string>()
  for (const file of files) {
    const slug = SLUG_FILE.exec(file.path.slice(ROADMAP_FOLDER.length + 1))?.[1]
    if (slug === undefined) continue
    listed.add(slug)
    if (file.state === 'unchanged') continue
    const previous = stored.get(slug)
    const place = { id: `${project}/${slug}`, project, slug, blob: file.blob, ...stamp }
    /** the last good fields under the file as it is now, with why it was not taken over */
    const broken = (parseError: string): InitiativeRecord => ({
      name: previous?.name ?? null,
      outcome: previous?.outcome ?? null,
      window: previous?.window ?? null,
      plans: previous?.plans ?? null,
      ...place,
      parseError: cleanMessage(parseError),
    })
    if (file.state === 'unreadable') {
      initiatives.push(broken(file.message))
      continue
    }
    const parsed = parseRoadmapMd(file.text)
    const refused = parsed.ok ? refusedByStore(parsed.front) : parsed.message
    if (!parsed.ok || refused !== null) {
      initiatives.push(broken(refused ?? ''))
      continue
    }
    const { name, outcome, window, plans } = parsed.front
    initiatives.push({ ...place, name, outcome, window: window ?? null, plans, parseError: null })
  }
  const removed = input.stored.filter((initiative) => !listed.has(initiative.slug)).map((initiative) => initiative.id)
  return { initiatives, removed }
}
