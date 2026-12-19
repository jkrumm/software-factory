import type { HygienePage } from '@software-factory/contract/project'
import { LLMS_FILE } from '../../domains/hygiene/hygiene.ts'
import { ARCHIVE_DIRS, type SweptCandidate } from '../../domains/hygiene/hygiene-model.ts'
import { gitOut, type Tools } from './git.ts'

/** Every tracked markdown file, relative to the checkout, forward slashes. */
export async function trackedMarkdown(tools: Tools, path: string): Promise<string[]> {
  const out = await gitOut(tools, path, ['ls-files', '-z', '*.md'])
  return out.split('\0').filter(Boolean)
}

const underNodeModules = (file: string): boolean => file.split('/').includes('node_modules')

const archived = (file: string): boolean => ARCHIVE_DIRS.some((dir) => file.startsWith(`${dir}/`))

/** Every tracked file a reader takes as published text: Markdown, MDX, Astro, HTML and every `llms.txt`. */
export async function trackedPublished(tools: Tools, path: string): Promise<string[]> {
  const out = await gitOut(tools, path, ['ls-files', '-z', '*.md', '*.mdx', '*.astro', '*.html', '*llms*.txt'])
  return out.split('\0').filter((file) => file !== '' && (!file.endsWith('.txt') || LLMS_FILE.test(file)))
}

/** The documents that describe the code as it is: not a record (`ARCHIVE_DIRS`), not a dependency. */
export const livingDocs = (markdown: string[]): string[] =>
  markdown.filter((file) => !archived(file) && !underNodeModules(file))

const pageOf = (pages: readonly HygienePage[], file: string): HygienePage | undefined =>
  pages.find((page) => new Bun.Glob(page.glob).match(file))

/** The documents the judgment picks from: the Markdown ones, every `llms.txt`, and what `hygiene.pages` matches. */
export async function judgedDocs(
  tools: Tools,
  path: string,
  markdown: string[],
  pages: readonly HygienePage[],
): Promise<string[]> {
  const tracked = (await gitOut(tools, path, ['ls-files', '-z'])).split('\0').filter(Boolean)
  const extra = tracked.filter((file) => LLMS_FILE.test(file) || pageOf(pages, file))
  return livingDocs([...new Set([...markdown, ...extra])])
}

/** Says which project each picked page makes claims about (`hygiene.pages` `against`). */
export const claiming = (candidates: SweptCandidate[], pages: readonly HygienePage[]): SweptCandidate[] =>
  candidates.map((candidate) => {
    const against = pageOf(pages, candidate.path)?.against
    return against === undefined ? candidate : { ...candidate, against }
  })
