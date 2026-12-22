import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseRoadmapMd } from '@software-factory/contract/roadmap-file'
import { type FolderProblem, isDirectory, oneSentence } from './plan-folder-check.ts'
import type { HostRepos } from './plan-repos.ts'

const SLUG = /^[a-z0-9][a-z0-9-]*$/

/**
 * Checks the initiative files of `docs/roadmap/`, the folder beside `docs/plan/`. A ref of this project is held to
 * `folderPlans`, one of another project to the host's repos (never its plans: a private repo may not be here to read).
 */
export async function checkInitiatives(input: {
  /** `docs/roadmap`; absent: no initiative */
  dir: string
  read: (path: string) => Promise<string>
  project: string
  /** the plan folders of this project */
  folderPlans: ReadonlySet<string>
  /** null: there is no environment to read, so another project's ref is not judged */
  host: HostRepos | null
}): Promise<{ problems: FolderProblem[]; warnings: FolderProblem[] }> {
  const { dir, read, project, folderPlans, host } = input
  const problems: FolderProblem[] = []
  const warnings: FolderProblem[] = []
  const names = isDirectory(dir) ? readdirSync(dir).filter((name) => name.endsWith('.md')) : []
  const namedBy = new Map<string, string>()
  for (const name of names.sort()) {
    const file = join(dir, name)
    if (isDirectory(file)) continue
    const at = (message: string, path: (string | number)[] = []): FolderProblem => ({
      file,
      line: 1,
      column: 1,
      path,
      message,
    })
    const slug = name.slice(0, -'.md'.length)
    if (!SLUG.test(slug))
      problems.push(at(`file name ${name} is not a slug: lowercase letters, digits, dashes, then .md`))
    let text: string
    try {
      text = await read(file)
    } catch (error) {
      problems.push(at(`cannot read the file: ${error instanceof Error ? error.message : String(error)}`))
      continue
    }
    const parsed = parseRoadmapMd(text)
    if (!parsed.ok) {
      problems.push(at(parsed.message))
      continue
    }
    if (!oneSentence(parsed.front.outcome))
      problems.push(at('outcome is one sentence: this holds more than one, or a line break', ['outcome']))
    for (const [i, ref] of parsed.front.plans.entries()) {
      const [owner = '', plan = ''] = ref.split('/')
      const warn = (message: string) => warnings.push(at(`plans.${i}: ${message}`, ['plans', i]))
      if (owner === project) {
        if (!folderPlans.has(plan)) warn(`${ref} has no plan folder docs/plan/${plan}/`)
      } else if (host !== null && !host.repos.has(owner)) warn(`${ref}: no repo ${owner} on this host`)
      const first = namedBy.get(ref)
      if (first === undefined) namedBy.set(ref, name)
      else warn(`${ref} is also in ${first}: a plan is in one initiative`)
    }
  }
  return { problems, warnings }
}
