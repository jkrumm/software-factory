import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { findCycle, largeSign, type PlanRow, YAML_OPTIONS } from '@software-factory/contract/plan'
import {
  doneSchemaOf,
  isReadRow,
  MISPLACED_ROW,
  ownerGateGaps,
  PlanMdFront,
  PlanRowFile,
  type FolderRow,
  type PlanProblem,
  parsePlanFolder,
  rowPlace,
} from '@software-factory/contract/plan-folder'
import { positionOf, type Problem, schemaProblems, yamlProblems } from '@software-factory/project-lint/yaml-problems'
import { LineCounter, parseDocument } from 'yaml'

/** The plan folder a path names: the whole `docs/plan`, or one plan of it; `legacy` is the `plan.yaml` beside it. */
export interface PlanTarget {
  root: string
  /** one plan's directory; null: the whole folder */
  plan: string | null
  legacy: string
}

export const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory()

/**
 * The folder a `plan check` argument means, or null for a single file of the legacy layout. A row file or `plan.md` inside
 * `docs/plan/` means its plan: one row is only judged beside the others.
 */
export function planTarget(path: string): PlanTarget | null {
  const parts = path.split(sep)
  const at = parts.findLastIndex((part, i) => part === 'plan' && parts[i - 1] === 'docs')
  const inside = at >= 0 && parts.length > at + 1
  if (at < 0 || !existsSync(path) || (!inside && !isDirectory(path))) return null
  const root = parts.slice(0, at + 1).join(sep)
  const name = inside ? parts[at + 1] : undefined
  const plan = name !== undefined && isDirectory(join(root, name)) ? join(root, name) : null
  return { root, plan, legacy: join(dirname(root), 'plan.yaml') }
}

export type FolderProblem = Problem & { file: string }

/** A row that is not under `done/`: the parse held it to the open row's schema. */
export type OpenRow = FolderRow & { row: PlanRowFile }

export interface FolderCheck {
  rows: number
  done: number
  /** the open rows of the target: the seat report reads them */
  open: OpenRow[]
  /** every row of the target, the done ones included: the graph reads them */
  all: FolderRow[]
  problems: FolderProblem[]
  warnings: FolderProblem[]
}

/** A file's YAML text as its document, the first line being line `1 + offset` of the file. */
function documentOf(text: string) {
  const lineCounter = new LineCounter()
  return { doc: parseDocument(text, { ...YAML_OPTIONS, lineCounter }), lineCounter }
}

/** Each issue of a file that did not read, at its line; the parser's own message where no document places one. */
function unreadProblems(text: string, problem: PlanProblem): FolderProblem[] {
  const isPlanMd = basename(problem.file) === 'plan.md'
  const front = isPlanMd ? /^---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] : text
  const offset = isPlanMd ? 1 : 0
  const whole = [{ file: problem.file, line: 1, column: 1, path: [], message: problem.message }]
  if (front === undefined) return whole
  const { doc, lineCounter } = documentOf(front)
  let found: Problem[] = yamlProblems(doc)
  if (found.length === 0) {
    try {
      const value: unknown = doc.toJS()
      const done = basename(dirname(problem.file)) === 'done'
      const schema = isPlanMd ? PlanMdFront : done ? doneSchemaOf(value) : PlanRowFile
      const parsed = schema.safeParse(value)
      if (!parsed.success) found = schemaProblems(doc, lineCounter, parsed.error)
    } catch {
      return whole
    }
  }
  return found.length === 0 ? whole : found.map((p) => ({ ...p, line: p.line + offset, file: problem.file }))
}

function placed(text: string | undefined, problem: PlanProblem): FolderProblem[] {
  if (problem.unread) return unreadProblems(text ?? '', problem)
  const path = problem.at ?? []
  let at = { line: 1, column: 1 }
  if (text !== undefined && path.length > 0) {
    const { doc, lineCounter } = documentOf(text)
    at = positionOf(doc, lineCounter, path)
  }
  return [{ file: problem.file, ...at, path, message: problem.message }]
}

/** Row files, and the `plan.md` of each plan, keyed by absolute path: the path a problem names, and the text read. */
async function folderFiles(
  root: string,
  read: (path: string) => Promise<string>,
): Promise<{ files: Map<string, string>; misplaced: PlanProblem[]; unreadable: FolderProblem[] }> {
  const names = isDirectory(root) ? readdirSync(root, { recursive: true, encoding: 'utf8' }) : []
  const files = new Map<string, string>()
  const unreadable: FolderProblem[] = []
  const misplaced: PlanProblem[] = []
  for (const name of names.sort()) {
    if (!/(\.ya?ml|(^|\/)plan\.md)$/.test(name)) continue
    const path = join(root, name)
    if (isDirectory(path)) continue
    // placed by its name below the folder
    if (!/(^|\/)plan\.md$/.test(name) && !rowPlace(name))
      misplaced.push({ file: path, level: 'error', message: MISPLACED_ROW })
    try {
      files.set(path, await read(path))
    } catch (error) {
      const message = `cannot read the file: ${error instanceof Error ? error.message : String(error)}`
      unreadable.push({ file: path, line: 1, column: 1, path: [], message })
    }
  }
  return { files, misplaced, unreadable }
}

/** An outcome is one sentence: no line break, and nothing after a sentence's end. */
export const oneSentence = (text: string): boolean => !/[\r\n]|[.!?]\s+\S/.test(text)

/** How a plan with open rows and none of name, about and outcome is told: an error. */
const ALL_MISSING_LEVEL: PlanProblem['level'] = 'error'

/** The message of a plan with open rows and none of name, about and outcome, whether its plan.md is there or not. */
const UNNAMED = 'plan.md has no name, about or outcome: add all three (docs/plan.md "The plan folder")'

/** A plan folder holding an open row file and no plan.md: that plan names none of the three. */
function unnamedFolders(files: ReadonlyMap<string, string>, root: string): PlanProblem[] {
  const folders = new Set(
    [...files.keys()]
      .filter((path) => /\.ya?ml$/.test(path) && basename(dirname(path)) !== 'done')
      .map((path) => dirname(path))
      .filter((folder) => folder !== root),
  )
  return [...folders]
    .filter((folder) => !files.has(join(folder, 'plan.md')))
    .map((folder) => ({ file: join(folder, 'plan.md'), level: ALL_MISSING_LEVEL, message: UNNAMED }))
}

/**
 * What a `plan.md` lacks of name, about and outcome. A later plan is always asked; any other only with an open row file: a
 * done one is history.
 */
function namingProblems(path: string, front: PlanMdFront, files: readonly string[]): PlanProblem[] {
  const later = front.later !== undefined
  if (!later && !files.some((other) => dirname(other) === dirname(path) && /\.ya?ml$/.test(other))) return []
  const fields = ['name', 'about', 'outcome'] as const
  const named = fields.filter((field) => front[field] !== undefined)
  if (named.length === 0) {
    return later
      ? [{ file: path, level: 'error', message: 'a later plan names name, about and outcome' }]
      : [{ file: path, level: ALL_MISSING_LEVEL, message: UNNAMED }]
  }
  const problems: PlanProblem[] = []
  if (named.length < fields.length) {
    const missing = fields.filter((field) => front[field] === undefined)
    const message = `plan.md names ${named.join(' and ')} but not ${missing.join(' and ')}: a plan names name, about and outcome together`
    problems.push({ file: path, level: 'error', message })
  }
  if (front.outcome !== undefined && !oneSentence(front.outcome))
    problems.push({
      file: path,
      level: 'error',
      message: 'outcome is one sentence: this holds more than one, or a line break',
    })
  return problems
}

/** A step that reads the outcome back: a row of the `read` template, one that `measures`, or a key ending in `-walk` or `-read`. */
const READ_KEY = /-(walk|read)$/

/**
 * A plan with an outcome and an open row, but no step that measures it (done rows count too). Advice only: a later plan, or
 * one with no open row, is not asked, and the exit code is not changed.
 */
function outcomeProblems(
  plans: ReadonlyMap<string, { file: string; front: PlanMdFront | null }>,
  rows: readonly FolderRow[],
): PlanProblem[] {
  const problems: PlanProblem[] = []
  for (const { file, front } of plans.values()) {
    if (front?.outcome === undefined || front.later !== undefined) continue
    const own = rows.filter((row) => row.file.startsWith(dirname(file) + sep))
    if (!own.some((row) => !row.done)) continue
    if (own.some((row) => isReadRow(row.row) || READ_KEY.test(row.key))) continue
    problems.push({
      file,
      level: 'warning',
      message: 'no step measures the outcome: add one with the template read',
      at: ['outcome'],
    })
  }
  return problems
}

/** What the `later.after` of the folder's plans names wrongly: the plan itself, a cycle, a plan that is not there. */
function laterProblems(
  plans: ReadonlyMap<string, { file: string; front: PlanMdFront | null }>,
  project: string,
): PlanProblem[] {
  const problems: PlanProblem[] = []
  const edges = new Map<string, string[]>()
  for (const [name, { file, front }] of plans) {
    const own: string[] = []
    for (const [i, ref] of (front?.later?.after ?? []).entries()) {
      const [owner, plan = ''] = ref.split('/')
      if (owner !== project) continue
      const at = ['later', 'after', i]
      if (plan === name)
        problems.push({ file, level: 'error', message: `later.after names the plan itself: ${ref}`, at })
      else if (!plans.has(plan))
        problems.push({ file, level: 'warning', message: `later.after names ${ref}, which has no plan.md here`, at })
      else own.push(plan)
    }
    edges.set(name, own)
  }
  const cycle = findCycle(edges)
  const first = plans.get(cycle?.[0] ?? '')
  if (cycle && first)
    problems.push({
      file: first.file,
      level: 'error',
      message: `later.after forms a cycle: ${cycle.join(' -> ')}`,
      at: ['later', 'after'],
    })
  return problems
}

/**
 * Checks a plan folder with the one parse of it (`parsePlanFolder`). The whole folder is read even for one plan, because a
 * key and a wait span plans: every error prints, whatever plan it sits in; counts and warnings are the target's.
 * Every path here is absolute, as the target's: the caller shows them relative to its own directory when it prints.
 */
export async function checkFolder(input: {
  target: PlanTarget
  read: (path: string) => Promise<string>
  /** the rows of the legacy file beside the folder; none when there is no file or it did not parse */
  legacyRows: readonly PlanRow[]
  /** the plan's project name: a `<project>:<key>` ref to its own row is that row */
  project: string
}): Promise<FolderCheck> {
  const { target, read, legacyRows, project } = input
  const { files, misplaced, unreadable } = await folderFiles(target.root, read)
  const isPlanMd = (path: string) => basename(path) === 'plan.md'
  const folder = parsePlanFolder({
    files: new Map([...files].filter(([path]) => !isPlanMd(path))),
    legacyKeys: legacyRows.map((row) => row.key),
    legacyEdges: new Map(legacyRows.map((row) => [row.key, row.after ?? []])),
    legacyFile: target.legacy,
    project,
  })
  // one plan.md a plan: each is parsed alone, as the parser reads one plan's
  const planMds = [...files].filter(([path]) => isPlanMd(path))
  const parsedMds = planMds.map(([path, text]) => ({
    path,
    ...parsePlanFolder({ files: new Map([[path, text]]) }),
  }))
  const plans = new Map(
    parsedMds
      .filter(({ path }) => dirname(path) !== target.root)
      .map(({ path, plan }) => [basename(dirname(path)), { file: path, front: plan?.front ?? null }]),
  )
  const found = [
    ...misplaced,
    ...folder.problems,
    ...unnamedFolders(files, target.root),
    ...parsedMds.flatMap(({ path, plan, problems }) =>
      plan === null ? problems : [...problems, ...namingProblems(path, plan.front, [...files.keys()])],
    ),
    ...laterProblems(plans, project),
    ...outcomeProblems(plans, folder.rows),
  ]
  const scope = target.plan === null ? '' : `${target.plan}${sep}`
  const place = (level: PlanProblem['level']) =>
    found
      .filter((problem) => problem.level === level && (level === 'error' || problem.file.startsWith(scope)))
      .flatMap((problem) => placed(files.get(problem.file), problem))
      .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  const own = folder.rows.filter((row) => row.file.startsWith(scope))
  const open = own.filter((row): row is OpenRow => !row.done)
  // only an open row: a done one is history, and the server still reads the older shape
  const gates = open.flatMap(({ file, row }) =>
    (row.gates ?? []).flatMap((gate, i) => {
      const gaps = 'owner' in gate ? ownerGateGaps(gate) : []
      if (gaps.length === 0) return []
      const message = `owner gate: ${gaps.join('; ')}`
      return placed(files.get(file), { file, level: 'error', message, at: ['gates', i] })
    }),
  )
  const large = open.flatMap(({ key, file, row }) => {
    const line = largeSign(row.facts, row.repo ?? project)
    if (line === null) return []
    const message = `row ${key}: ${line}`
    return placed(files.get(file), { file, level: 'warning', message, at: ['facts', 'change'] })
  })
  return {
    rows: open.length,
    done: own.filter((row) => row.done).length,
    open,
    all: own,
    problems: [...unreadable, ...place('error'), ...gates],
    warnings: [...place('warning'), ...large],
  }
}
