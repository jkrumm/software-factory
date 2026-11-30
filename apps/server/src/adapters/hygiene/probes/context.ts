import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { documentBudgetsOf, readProject } from '@software-factory/contract/project'
import { parse } from 'yaml'
import { gitOut, type Tools } from '../git.ts'
import { type Outcome, clean, finding, found, skipped } from './finding.ts'
import type { ProbeFinding } from '../../../domains/hygiene/hygiene-model.ts'

/**
 * The owner's byte budgets for the files an agent loads on every turn (dotfiles `rules/writing-for-agents.md`, 2026-11-16,
 * table "Where a fact goes" and section Budgets; the measurements are in dotfiles `docs/writing-for-agents.md`): a root
 * `AGENTS.md` is loaded by every task in its repo, a nested one by the work in its directory. Over is strictly more.
 */
const ROOT_BUDGET_BYTES = 12_000
const NESTED_BUDGET_BYTES = 8_000
const SECTIONS_SHOWN = 5

const MAX_LINES = 8
const HEADING_CHARS = 40

const RULE =
  `Budgets: ${ROOT_BUDGET_BYTES} bytes for the root AGENTS.md, ${NESTED_BUDGET_BYTES} for a nested one ` +
  "(dotfiles rules/writing-for-agents.md, table 'Where a fact goes'). The work is a split with a ledger and a marker proof, not a shortening by deletion."

const DOCUMENT_RULE =
  'Over a byte budget this repo declares (project.yaml budgets.documents). The work is to move detail to where it belongs and keep every fact, ' +
  'not to delete it or raise the budget.'

/** One `## ` section of a file and what it weighs. */
export interface Section {
  heading: string
  bytes: number
}

/** One tracked AGENTS.md and its size. */
interface ContextFile {
  file: string
  bytes: number
  nested: boolean
}

/** One declared document and its budget; `bytes` is absent when git does not track the path. */
interface DocumentFile {
  file: string
  budget: number
  bytes?: number
}

const FENCE = /^\s*(?:```|~~~)/

/** The `## ` sections of a Markdown text, largest first: bytes from the heading line to the next `## ` line, fenced code ignored. */
export function sections(text: string): Section[] {
  const out: Section[] = []
  let fenced = false
  let current: Section | undefined
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    if (FENCE.test(line)) fenced = !fenced
    const size = Buffer.byteLength(line) + 1
    if (!fenced && line.startsWith('## ')) {
      current = { heading: line.slice(3).trim(), bytes: size }
      out.push(current)
    } else if (current) current.bytes += size
  }
  return out.sort((a, b) => b.bytes - a.bytes || a.heading.localeCompare(b.heading))
}

const bytesOf = (value: number): string => `${value} bytes`

const cut = (heading: string): string =>
  heading.length > HEADING_CHARS ? `${heading.slice(0, HEADING_CHARS - 1)}…` : heading

const documentLine = ({ file, bytes, budget }: DocumentFile): string =>
  bytes === undefined
    ? `${file}: declared in budgets.documents but not tracked: fix the path or drop the key`
    : `${file}: ${bytesOf(bytes)}, over its declared budget of ${budget} by ${bytes - budget}`

/** The one finding of a repo: the files over budget, the root's largest sections, the rules. Empty when none is over. */
function toFindings(over: ContextFile[], documents: DocumentFile[], rootText: string | undefined): ProbeFinding[] {
  if (!over.length && !documents.length) return []
  const root = over.find((file) => !file.nested)
  const nested = over.filter((file) => file.nested).sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file))
  const lines: string[] = [...(over.length ? [RULE] : []), ...(documents.length ? [DOCUMENT_RULE] : [])]
  const rest = [
    ...documents.map(documentLine),
    ...nested.map((file) => `${file.file}: ${bytesOf(file.bytes)}, over the nested budget of ${NESTED_BUDGET_BYTES}`),
  ]
  if (root) {
    lines.push(
      `${root.file}: ${bytesOf(root.bytes)}, over the root budget of ${ROOT_BUDGET_BYTES} by ${root.bytes - ROOT_BUDGET_BYTES}`,
    )
    // Beside declared documents the sections take what the files' lines leave, so each of those is named while the lines last.
    const shownSections = documents.length
      ? Math.max(Math.min(SECTIONS_SHOWN, MAX_LINES - lines.length - rest.length), 0)
      : SECTIONS_SHOWN
    for (const section of sections(rootText ?? '').slice(0, shownSections))
      lines.push(`  ${root.file} ## ${cut(section.heading)}: ${bytesOf(section.bytes)}`)
  }
  const room = MAX_LINES - lines.length
  const shown = rest.length > room ? rest.slice(0, Math.max(room - 1, 0)) : rest
  lines.push(...shown)
  if (shown.length < rest.length) {
    const hidden = rest.length - shown.length
    lines.push(
      documents.length
        ? `and ${hidden} more files over their budget`
        : `and ${hidden} more nested AGENTS.md over ${NESTED_BUDGET_BYTES} bytes`,
    )
  }
  const title = root
    ? 'Hygiene: the root AGENTS.md is over its byte budget'
    : nested.length
      ? 'Hygiene: a nested AGENTS.md is over its byte budget'
      : 'Hygiene: a document is over its byte budget'
  return [finding('context', 'context', title, lines, over.length + documents.length)]
}

/**
 * The checkout's own `budgets.documents`, so a budget and the document it judges are of one commit. A project file that
 * does not parse declares none: the `project` probe reports it.
 */
function declaredBudgets(path: string): { path: string; bytes: number }[] {
  const text = readText(path, 'project.yaml')
  if (text === undefined) return []
  try {
    const { parsed } = readProject(parse(text))
    return parsed.success ? documentBudgetsOf(parsed.data) : []
  } catch {
    return []
  }
}

const isContextFile = (file: string): boolean => file === 'AGENTS.md' || file.endsWith('/AGENTS.md')

const readText = (path: string, file: string): string | undefined => {
  try {
    return readFileSync(join(path, file), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * The size rule for the files agents load on every turn and for the documents the repo's `budgets.documents` names, read
 * from the checkout: the root `AGENTS.md` over 12,000 bytes, a nested one git tracks over 8,000, or a declared document
 * over its size (or not tracked, so a renamed file does not lose its budget unseen) is one finding for the repo, key
 * `context`, so next week's pass dedups. `skipped` when the repo tracks no AGENTS.md and declares no document.
 */
export async function contextProbe(tools: Tools, path: string): Promise<Outcome> {
  const all = (await gitOut(tools, path, ['ls-files', '-z'])).split('\0')
  const files: ContextFile[] = []
  let rootText: string | undefined
  for (const file of all.filter(isContextFile)) {
    const text = readText(path, file)
    if (text === undefined) continue
    const nested = file !== 'AGENTS.md'
    if (!nested) rootText = text
    files.push({ file, bytes: Buffer.byteLength(text), nested })
  }
  const budgets = declaredBudgets(path)
  if (!files.length && !budgets.length) return skipped('no AGENTS.md in the repo')
  const tracked = new Set(all)
  const documents = budgets.map(({ path: file, bytes: budget }): DocumentFile => {
    const text = tracked.has(file) ? readText(path, file) : undefined
    return text === undefined ? { file, budget } : { file, budget, bytes: Buffer.byteLength(text) }
  })
  const over = files.filter((file) => file.bytes > (file.nested ? NESTED_BUDGET_BYTES : ROOT_BUDGET_BYTES))
  const overDocuments = documents.filter((doc) => doc.bytes === undefined || doc.bytes > doc.budget)
  const declared = budgets.length ? `, ${documents.length} declared documents, ${overDocuments.length} over budget` : ''
  const detail = `${files.length} AGENTS.md files, ${over.length} over budget${declared}`
  return over.length || overDocuments.length ? found(detail, toFindings(over, overDocuments, rootText)) : clean(detail)
}
