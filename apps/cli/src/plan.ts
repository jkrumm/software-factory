import { existsSync, readdirSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { PLAN_LIMITS, PlanGraphModel, repoRootsOf } from '@software-factory/contract'
import {
  type PlanFile,
  parsePlan,
  planAdvice,
  planFileSchema,
  prefixedWait,
  YAML_OPTIONS,
} from '@software-factory/contract/plan'
import { LineCounter, parse, parseDocument } from 'yaml'
import { OPERATIONS } from './generated/operations.ts'
import planDoc from '../../../docs/plan.md' with { type: 'text' }
import { publicScanOf } from './plan-public-scan.ts'
import { repoNameOfCheckout } from './checkout.ts'
import { sayNotice } from './held.ts'
import { EXIT, usage } from './exit.ts'
import { type Format, render } from './output.ts'
import { type Io, runOperation } from './operation.ts'
import {
  checkFolder,
  type FolderProblem,
  isDirectory,
  type OpenRow,
  type PlanTarget,
  planTarget,
} from './plan-folder-check.ts'
import { freeAtLanding, liveGraph, planFolderGraph, planGraph, planSvg, rowSeat } from './plan-graph.ts'
import { planPromoteVerb, planShelveVerb } from './plan-later.ts'
import { planNewVerb } from './plan-new.ts'
import { planPutVerb } from './plan-put.ts'
import { type HostRepos, hostRepos, misplacedRows } from './plan-repos.ts'
import { checkInitiatives } from './roadmap-check.ts'
import {
  type Problem,
  positionOf,
  problemLines,
  schemaProblems,
  yamlProblems,
} from '@software-factory/project-lint/yaml-problems'

const DEFAULT_FILE = 'docs/plan.yaml'
const DEFAULT_FOLDER = 'docs/plan'

const NESTED_HINT =
  'a one-line fact containing ": " must be quoted or written as a block scalar (`why: |` and the text indented below)'

const formatOf = (value: string | undefined, fallback: Format): Format => {
  const format = value ?? fallback
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  return format
}

/**
 * The plan's project name and declared lanes. The name is the server's: `project.yaml`'s, else the directory name of the
 * repo's main checkout. Stdin has neither; the lanes are unknown without a project file.
 */
async function projectOf(file: string, io: Io): Promise<{ name: string; lanes: string[] | null }> {
  if (file === '-') return { name: '<plan>', lanes: null }
  const root = dirname(dirname(resolve(file)))
  const unknown = { name: repoNameOfCheckout(root) ?? '<plan>', lanes: null }
  try {
    const text = await io.readFile(resolve(root, 'project.yaml'))
    const project: unknown = parse(text)
    if (project === null || typeof project !== 'object') return unknown
    const { name, lanes } = project as { name?: unknown; lanes?: unknown }
    return {
      name: typeof name === 'string' ? name : unknown.name,
      lanes: lanes !== null && typeof lanes === 'object' ? Object.keys(lanes) : [],
    }
  } catch {
    return unknown
  }
}

/** One row as the seat report reads it: a legacy row and a folder row are asked the same questions. */
interface SeatInput {
  key: string
  seat?: PlanFile['rows'][number]['seat']
  kind?: string
  issue?: unknown
  repo?: string
  facts?: Record<string, unknown>
  paths?: readonly string[]
  /** no wait and no date gate: the row can file at landing */
  free: boolean
}

const legacySeatInput = (row: PlanFile['rows'][number]): SeatInput => ({
  key: row.key,
  seat: row.seat,
  kind: row.kind,
  issue: row.issue,
  repo: row.repo,
  facts: row.facts,
  free: freeAtLanding(row),
})

/** A folder's open row: `after`, `needs` and any `gates` entry hold it back, as `after_days` and `not_before` hold a legacy row. */
const folderSeatInput = ({ key, row }: OpenRow): SeatInput => ({
  key,
  seat: row.seat,
  kind: row.kind,
  repo: row.repo,
  facts: row.facts,
  paths: row.paths,
  free: (row.after?.length ?? 0) === 0 && (row.needs?.length ?? 0) === 0 && (row.gates ?? []).length === 0,
})

/** The seat each row starts on by the checklist, and the width: the rows free at landing, per repo. */
function seatReport(rows: readonly SeatInput[], project: string) {
  const seats = rows.map((row) => ({ key: row.key, ...rowSeat(row) }))
  const byRepo = new Map<string, number>()
  for (const row of rows) {
    if (!row.free) continue
    const repo = row.repo ?? project
    byRepo.set(repo, (byRepo.get(repo) ?? 0) + 1)
  }
  const summary = {
    rows: rows.length,
    light: seats.filter((row) => row.seat === 'light').length,
    lead: seats.filter((row) => row.seat === 'lead').length,
    opus: seats.filter((row) => row.seat === 'opus').length,
    width: { free: [...byRepo.values()].reduce((sum, count) => sum + count, 0), byRepo: Object.fromEntries(byRepo) },
  }
  return { seats, summary }
}

type SeatSummary = ReturnType<typeof seatReport>['summary']
type SeatRows = ReturnType<typeof seatReport>['seats']

/** The one-in-ten limit on opus rows: a warning, never a problem. */
const opusWarning = (summary: SeatSummary): string | null =>
  summary.opus * 10 > summary.rows
    ? `opus ${summary.opus} of ${summary.rows} rows: one in ten is the plan's limit; say why in each seat.why`
    : null

/** The summary line of a seat report; `label` names the plan of a folder. */
const seatLine = (summary: SeatSummary, label = 'seats'): string => {
  const free = Object.entries(summary.width.byRepo)
    .map(([repo, count]) => `${repo} ${count}`)
    .join(', ')
  return `${label}: ${summary.rows} rows: light ${summary.light}, lead ${summary.lead}, opus ${summary.opus}; width at landing: ${summary.width.free} free (${free}) (by the checklist)`
}

/** One line per row filed on a seat, and one per row that starts on the lead row. */
const seatRowLines = (seats: SeatRows): string[] =>
  seats.flatMap((row) => {
    if (row.filed !== null) return [`row ${row.key}: seat ${row.filed} as filed`]
    if (row.seat !== 'lead') return []
    const why = row.misses.length > 0 ? `misses ${row.misses.join(', ')}` : 'kind incident'
    return [`row ${row.key}: starts on the lead row, ${why}`]
  })

/** The open rows of a folder by plan (the directory under `docs/plan`), each plan with its own seat report. */
function folderPlans(rows: readonly OpenRow[], root: string, project: string) {
  const plans = new Map<string, OpenRow[]>()
  for (const row of rows) {
    const inside = row.file.slice(root.length + 1)
    // a row file with no plan directory is no plan's: it reads under a name of its own
    const plan = inside.includes(sep) ? (inside.split(sep)[0] ?? '(root)') : '(root)'
    plans.set(plan, [...(plans.get(plan) ?? []), row])
  }
  return [...plans].map(([plan, group]) => ({ plan, report: seatReport(group.map(folderSeatInput), project) }))
}

/** Every problem of a plan file's text, each with the line and column it sits at, and the warnings. Never throws. */
async function check(
  text: string,
  project: () => Promise<{ name: string; lanes: string[] | null }>,
  repos: (name: string) => HostRepos | null = () => null,
  home: readonly string[] = [],
): Promise<{
  rows: number
  problems: Problem[]
  warnings: string[]
  report?: ReturnType<typeof seatReport>
  plan?: PlanFile
  /** the project name the rows were read under, set with `plan` */
  project?: string
}> {
  if (Buffer.byteLength(text) > PLAN_LIMITS.maxBytes) {
    const message = `the file is larger than ${PLAN_LIMITS.maxBytes} bytes (${Buffer.byteLength(text)}); a plan over the limit is a broken plan`
    return { rows: 0, problems: [{ line: 1, column: 1, path: [], message }], warnings: [] }
  }
  const lineCounter = new LineCounter()
  const doc = parseDocument(text, { ...YAML_OPTIONS, lineCounter })
  if (doc.errors.length > 0) {
    const hint = (message: string) => (/nested mappings/i.test(message) ? NESTED_HINT : undefined)
    return { rows: 0, problems: yamlProblems(doc, hint), warnings: [] }
  }
  let raw: unknown
  try {
    raw = doc.toJS()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { rows: 0, problems: [{ line: 1, column: 1, path: [], message }], warnings: [] }
  }
  const parsed = planFileSchema(home).safeParse(raw)
  if (parsed.success) {
    const { name, lanes } = await project()
    const wait = prefixedWait(parsed.data, name)
    if (wait)
      return {
        rows: 0,
        problems: [{ ...positionOf(doc, lineCounter, wait.path), path: wait.path, message: wait.message }],
        warnings: [],
      }
    const result = parsePlan(raw, lanes, undefined, home)
    const warnings = result.ok ? [...result.warnings, ...planAdvice(result.plan, name)] : []
    const report = seatReport(parsed.data.rows.map(legacySeatInput), name)
    const host = repos(name)
    if (host !== null && result.ok) warnings.push(...misplacedRows(result.plan.rows, host))
    const opus = opusWarning(report.summary)
    if (opus !== null) warnings.push(opus)
    return { rows: parsed.data.rows.length, problems: [], warnings, report, plan: parsed.data, project: name }
  }
  const problems = schemaProblems(doc, lineCounter, parsed.error)
  return { rows: 0, problems, warnings: [] }
}

/** The host's repos beside the plan at `file`, for the misplaced-row warning; null where there is no environment to read. */
const reposBeside =
  (file: string, io: Io) =>
  (name: string): HostRepos | null =>
    Object.keys(io.env).length === 0
      ? null
      : hostRepos(repoRootsOf(io.env), { name: name === '<plan>' ? null : name, dir: dirname(dirname(file)) })

/** A plan folder, with the legacy file beside it: both layouts are valid, so both are checked and share their keys. */
async function checkFolderVerb(input: {
  arg: string
  target: PlanTarget
  base: string
  format: Format
  io: Io
}): Promise<number> {
  const { arg, target, base, format, io } = input
  const show = (path: string) => (isAbsolute(arg) ? path : relative(base, path))
  const read = (path: string) => io.readFile(path)
  const legacyLabel = show(target.legacy)
  const legacy = existsSync(target.legacy)
    ? await check(await read(target.legacy), () => projectOf(target.legacy, io), reposBeside(target.legacy, io))
    : null
  const project = (await projectOf(target.legacy, io)).name
  const folder = await checkFolder({ target, read, legacyRows: legacy?.plan?.rows ?? [], project })
  // a message names paths too (a duplicate key, the legacy file): shown the same way as the file prefix
  const prefix = (dir: string) => (show(dir) === '' ? '' : `${show(dir)}${sep}`)
  const at = (p: FolderProblem): FolderProblem => ({
    ...p,
    file: show(p.file),
    message: p.message
      .split(`${target.root}${sep}`)
      .join(prefix(target.root))
      .split(target.legacy)
      .join(show(target.legacy)),
  })
  const folderProblems = folder.problems.map(at)
  const initiatives = await checkInitiatives({
    dir: join(dirname(target.root), 'roadmap'),
    read,
    project,
    folderPlans: new Set(readdirSync(target.root).filter((name) => isDirectory(join(target.root, name)))),
    host: reposBeside(target.legacy, io)(project),
  })
  const folderWarnings = [...folder.warnings, ...(target.plan === null ? initiatives.warnings : [])].map(at)
  const problems = [
    ...(legacy?.problems ?? []).map((p) => ({ file: legacyLabel, ...p })),
    ...folderProblems,
    ...initiatives.problems.map(at),
  ]
  // the legacy file's warnings are no plan's, so a check of one plan leaves them out
  const legacyWarnings =
    target.plan === null ? (legacy?.warnings ?? []).map((w) => `${legacyLabel}: warning: ${w}`) : []
  const ok = problems.length === 0
  // the seats of the open rows, one report per plan; only a folder that reads gets one
  const plans = ok ? folderPlans(folder.open, target.root, project) : []
  // the wrong-repo warning reads the open rows against the repos beside the folder, as a plan file's rows do
  const host = ok ? reposBeside(target.legacy, io)(project) : null
  const aimed =
    host === null
      ? []
      : folder.open.flatMap((open) =>
          misplacedRows([{ key: open.key, ...open.row }], host).map((message) => ({ file: show(open.file), message })),
        )
  const opus = plans.flatMap(({ plan, report }) => {
    const message = opusWarning(report.summary)
    // empty where the caller stands in that directory
    const label = show(plan === '(root)' ? target.root : join(target.root, plan)) || '.'
    return message === null ? [] : [{ label, message }]
  })
  const lines = [
    ...problems.flatMap((p) => problemLines(p.file, [p])),
    ...legacyWarnings,
    ...folderWarnings.flatMap((p) => problemLines(p.file, [p], 'warning')),
    ...aimed.map(({ file, message }) => `${file}: warning: ${message}`),
    ...opus.map(({ label, message }) => `${label}: warning: ${message}`),
    ...(ok && legacy ? [`ok: ${legacyLabel}, ${legacy.rows} rows`] : []),
    ...(ok ? [`ok: ${arg}, ${folder.rows} rows, ${folder.done} done`] : []),
    ...plans.flatMap(({ plan, report }) => [
      seatLine(report.summary, plan === '(root)' ? 'seats (root rows)' : `seats (plan ${plan})`),
      ...seatRowLines(report.seats),
    ]),
  ]
  const warnings = [
    ...legacyWarnings,
    ...folderWarnings.map((p) => `${p.file}:${p.line}:${p.column}: warning: ${p.message}`),
    ...aimed.map(({ file, message }) => `${file}: warning: ${message}`),
    ...opus.map(({ message }) => message),
  ]
  const answer = {
    ok,
    file: arg,
    rows: folder.rows,
    done: folder.done,
    errors: problems,
    warnings,
    seats: plans.flatMap(({ report }) => report.seats),
    plans: plans.map(({ plan, report }) => ({ plan, summary: report.summary, seats: report.seats })),
  }
  io.out(render(format, io.held ? io.held.into(answer) : answer, lines.join('\n')))
  if (!ok) throw usage(`${arg}: ${problems.length} problem(s)`)
  return EXIT.ok
}

/** The text of a plan file argument (`-` is stdin) and the name its problems are printed under. */
async function readPlan(file: string, path: string, io: Io): Promise<{ text: string; label: string }> {
  try {
    const text = file === '-' ? await io.stdin() : await io.readFile(path)
    return { text, label: file === '-' ? '<stdin>' : file }
  } catch (error) {
    throw usage(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The flags of `plan check` and `plan graph`: `--home` is the plan file a fragment joins. */
export function parsePlanArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: { format: { type: 'string' }, home: { type: 'string' } },
    allowPositionals: true,
  })
}

/** The keys of the plan a fragment joins (`--home <plan.yaml>`, relative to `base`); none without the flag. */
async function homeKeysOf(home: string | undefined, base: string, io: Io): Promise<string[]> {
  if (home === undefined) return []
  let text: string
  try {
    text = await io.readFile(resolve(base, home))
  } catch (error) {
    throw usage(`cannot read --home ${home}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (Buffer.byteLength(text) > PLAN_LIMITS.maxBytes)
    throw usage(`--home ${home}: the file is larger than ${PLAN_LIMITS.maxBytes} bytes`)
  const doc = parseDocument(text, YAML_OPTIONS)
  if (doc.errors.length > 0) throw usage(`--home ${home}: ${doc.errors[0]?.message ?? 'not YAML'}`)
  let raw: unknown
  try {
    raw = doc.toJS()
  } catch (error) {
    throw usage(`--home ${home}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const rows = (raw as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) throw usage(`--home ${home}: no rows list to take the keys from`)
  return rows.flatMap((row: { key?: unknown } | null) => (typeof row?.key === 'string' ? [row.key] : []))
}

/** The flags of `plan schema`, which takes no argument. */
export function parsePlanSchemaArgs(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: { format: { type: 'string' } }, allowPositionals: false })
}

const GRAPH_USAGE =
  'factory plan graph [path] [--format svg|json] [--home <plan.yaml>]; factory plan graph <project>/<plan> --live [--critical]'

/** The flags of `plan graph`: `--live` draws a plan the server holds, `--critical` marks its longest remaining chain. */
export function parseGraphArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      format: { type: 'string' },
      home: { type: 'string' },
      live: { type: 'boolean' },
      critical: { type: 'boolean' },
    },
    allowPositionals: true,
  })
}

/** `read plan-graph` through the generated verb, so its credential, retries and errors are every read's. */
async function readLive(plan: string, io: Io): Promise<PlanGraphModel> {
  const op = OPERATIONS.find((one) => one.operationId === 'read.plan-graph')
  if (!op) throw new Error('the generated operations have no read.plan-graph')
  let out = ''
  await runOperation(
    op,
    { args: [], flags: { plan }, order: [], format: 'json' },
    {
      ...io,
      out: (text) => {
        out += text
      },
    },
  )
  return PlanGraphModel.parse(JSON.parse(out))
}

/** The graph of a plan folder, or of one plan of it. */
async function folderGraph(input: { target: PlanTarget; base: string; io: Io }) {
  const { target, base, io } = input
  const read = (path: string) => io.readFile(path)
  const legacy = existsSync(target.legacy)
    ? await check(await read(target.legacy), () => projectOf(target.legacy, io))
    : null
  const project = (await projectOf(target.legacy, io)).name
  const checked = await checkFolder({ target, read, legacyRows: legacy?.plan?.rows ?? [], project })
  if (checked.problems.length > 0) {
    const arg = relative(base, target.plan ?? target.root)
    for (const problem of checked.problems)
      io.err(`${problemLines(relative(base, problem.file), [problem]).join('\n')}\n`)
    throw usage(`${arg}: ${checked.problems.length} problem(s)`, `factory plan check ${arg}`)
  }
  return planFolderGraph(checked.all, project)
}

async function graphVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseGraphArgs>
  try {
    parsed = parseGraphArgs(argv)
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), GRAPH_USAGE)
  }
  const { values, positionals } = parsed
  if (positionals.length > 1) throw usage('usage: plan graph [path]', 'factory plan graph docs/plan')
  const format = values.format ?? 'svg'
  if (format !== 'svg' && format !== 'json') throw usage(`--format must be svg or json, got: ${format}`)
  const base = io.cwd?.() ?? process.cwd()
  if (values.live) {
    const [plan] = positionals
    if (!plan || values.home !== undefined) {
      throw usage('--live takes <project>/<plan> and no --home', 'factory plan graph software-factory/demo --live')
    }
    const model = await readLive(plan, io)
    io.out(
      format === 'json' ? render('json', model, '') : planSvg(liveGraph(model, { critical: values.critical === true })),
    )
    return EXIT.ok
  }
  const file = positionals[0] ?? (isDirectory(resolve(base, DEFAULT_FOLDER)) ? DEFAULT_FOLDER : DEFAULT_FILE)
  const path = resolve(base, file)
  const target = file === '-' ? null : planTarget(path)
  if (target !== null && values.home !== undefined)
    throw usage('--home takes a plan file, not a folder', 'factory plan graph <fragment.yaml> --home <plan.yaml>')
  // a file or folder always marks its longest chain, so `--critical` changes nothing here
  let graph: ReturnType<typeof planGraph>
  if (target !== null) graph = await folderGraph({ target, base, io })
  else {
    const { text, label } = await readPlan(file, path, io)
    const home = await homeKeysOf(values.home, base, io)
    const { problems, plan, project } = await check(
      text,
      () => projectOf(file === '-' ? file : path, io),
      undefined,
      home,
    )
    if (plan === undefined || project === undefined) {
      io.err(`${problemLines(label, problems).join('\n')}\n`)
      throw usage(`${label}: ${problems.length} problem(s)`, `factory plan check ${file}`)
    }
    graph = planGraph(plan, project)
  }
  io.out(format === 'json' ? render('json', graph, '') : planSvg(graph))
  return EXIT.ok
}

async function checkVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parsePlanArgs>
  try {
    parsed = parsePlanArgs(argv)
  } catch (error) {
    throw usage(
      error instanceof Error ? error.message : String(error),
      'factory plan check [path] [--format json|plain] [--home <plan.yaml>]',
    )
  }
  if (parsed.positionals.length > 1) throw usage('usage: plan check [path]', 'factory plan check docs/plan')
  const format = formatOf(parsed.values.format, 'plain')
  const base = io.cwd?.() ?? process.cwd()
  const file = parsed.positionals[0] ?? (isDirectory(resolve(base, DEFAULT_FOLDER)) ? DEFAULT_FOLDER : DEFAULT_FILE)
  const path = resolve(base, file)
  const target = file === '-' ? null : planTarget(path)
  if (target !== null && parsed.values.home !== undefined)
    throw usage('--home takes a plan file, not a folder', 'factory plan check <fragment.yaml> --home <plan.yaml>')
  // warnings only: they never change the exit code
  if (file !== '-') for (const line of await publicScanOf(path)) sayNotice(io, `public scan: ${line}\n`)
  if (target !== null) return await checkFolderVerb({ arg: file, target, base, format, io })
  const { text, label } = await readPlan(file, path, io)
  const home = await homeKeysOf(parsed.values.home, base, io)
  const { rows, problems, warnings, report } = await check(
    text,
    () => projectOf(file === '-' ? file : path, io),
    file === '-' ? undefined : reposBeside(path, io),
    home,
  )
  const ok = problems.length === 0
  const lines = [
    ...problemLines(label, problems),
    ...warnings.map((w) => `${label}: warning: ${w}`),
    ...(ok ? [`ok: ${label}, ${rows} rows`] : []),
    ...(report ? [seatLine(report.summary), ...seatRowLines(report.seats)] : []),
  ]
  const errors = problems.map(({ line, column, path, message, hint }) => ({
    line,
    column,
    path,
    message,
    ...(hint ? { hint } : {}),
  }))
  const answer = {
    ok,
    file: label,
    rows,
    errors,
    warnings,
    seats: report?.seats ?? [],
    ...(report ? { summary: report.summary } : {}),
  }
  io.out(render(format, io.held ? io.held.into(answer) : answer, lines.join('\n')))
  if (!ok) throw usage(`${label}: ${problems.length} problem(s)`)
  return EXIT.ok
}

function schemaVerb(argv: readonly string[], io: Io): number {
  let values: { format?: string }
  try {
    values = parsePlanSchemaArgs(argv).values
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), 'factory plan schema [--format json|plain]')
  }
  const format = formatOf(values.format, 'plain')
  io.out(
    format === 'json' ? render(format, { format: planDoc }, '') : planDoc.endsWith('\n') ? planDoc : `${planDoc}\n`,
  )
  return EXIT.ok
}

/** `factory plan schema | new | put | promote | shelve | check [path] | graph [file]`: the format page, a new, promoted or shelved plan, a check and a picture; no server, no token. `put` lands one row and reads the server. */
export async function planVerb(argv: readonly string[], io: Io): Promise<number> {
  if (argv[0] === 'schema') return schemaVerb(argv.slice(1), io)
  if (argv[0] === 'new') return await planNewVerb(argv.slice(1), io)
  if (argv[0] === 'put') return await planPutVerb(argv.slice(1), io)
  if (argv[0] === 'promote') return await planPromoteVerb(argv.slice(1), io)
  if (argv[0] === 'shelve') return await planShelveVerb(argv.slice(1), io)
  if (argv[0] === 'check') return await checkVerb(argv.slice(1), io)
  if (argv[0] === 'graph') return await graphVerb(argv.slice(1), io)
  throw usage(
    'usage: plan schema | plan new <project>/<plan> | plan put <project>/<plan> <key> | plan promote <project>/<plan> | plan shelve <project>/<plan> | plan check [path] | plan graph [file]',
    'factory plan schema; factory plan check docs/plan',
  )
}
