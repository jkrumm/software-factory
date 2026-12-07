import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { PlanKey, type PlanRow, parsePlan, parseYamlText } from '@software-factory/contract/plan'
import {
  fromLegacyRow,
  type Need,
  type PlanDoneStub,
  type PlanRowFile,
  parsePlanFolder,
  toLegacyRow,
} from '@software-factory/contract/plan-folder'
import { stringify } from 'yaml'
import { repoNameOfCheckout } from './checkout.ts'
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { render } from './output.ts'
import { checkFolder, isDirectory } from './plan-folder-check.ts'

const USAGE =
  'factory plan split [docs/plan.yaml] [--plan <name> | --by-prefix] [--out docs/plan] [--verify] [--format json|plain]'

/** What the legacy file holds once its rows are files: no key lives in both layouts. */
const EMPTIED = 'version: 1\nrows: []\n'

const yamlOf = (value: unknown): string => stringify(value, { lineWidth: 0, aliasDuplicateObjects: false })

/** The comment block at the top of the legacy file, as Markdown. */
const headerOf = (text: string): string => {
  const lines = text.split('\n')
  const end = lines.findIndex((line) => line.trim() !== '' && !line.startsWith('#'))
  return lines
    .slice(0, end === -1 ? lines.length : end)
    .map((line) => line.replace(/^# ?/, ''))
    .join('\n')
    .trim()
}

/** The legacy rows that only name their Issue, and how a ref finds one: by key, with or without this project's name. */
function stubsOf(rows: readonly PlanRow[], project: string) {
  const issueOf = new Map<string, number>()
  const keyOf = new Map<number, string>()
  for (const { key, issue } of rows) {
    if (issue === undefined) continue
    issueOf.set(key, issue)
    if (!keyOf.has(issue)) keyOf.set(issue, key)
  }
  const bare = (ref: string): string => (ref.startsWith(`${project}:`) ? ref.slice(project.length + 1) : ref)
  /** a ref to a stub as `'#<issue>'`; any other loses this project's name, which the folder reads as another project's */
  const toIssue = (ref: string): string => {
    const issue = issueOf.get(bare(ref))
    return issue === undefined ? bare(ref) : `#${issue}`
  }
  /** `'#<issue>'` back as its stub's key */
  const toKey = (ref: string): string => (ref.startsWith('#') ? (keyOf.get(Number(ref.slice(1))) ?? ref) : ref)
  return { toIssue, toKey }
}

const mapRefs = (file: PlanRowFile, map: (ref: string) => string): PlanRowFile => {
  const need = (entry: Need): Need => (typeof entry === 'string' ? map(entry) : { ...entry, row: map(entry.row) })
  return {
    ...file,
    ...(file.after ? { after: file.after.map(map) } : {}),
    ...(file.needs ? { needs: file.needs.map(need) } : {}),
  }
}

interface Split {
  /** path under the plan folder to text */
  files: Map<string, string>
  plans: string[]
  open: number
  done: number
}

/** The legacy rows as the files of a plan folder. Pure; throws a usage error on what has no place in a folder. */
function splitPlan(input: {
  rows: readonly PlanRow[]
  /** the legacy file's header comments, the body of each `plan.md` */
  header: string
  project: string
  planOf: (key: string) => string
}): Split {
  const { rows, header, project, planOf } = input
  const stubs = stubsOf(rows, project)
  const files = new Map<string, string>()
  const plans = new Set<string>()
  let done = 0
  for (const row of rows) {
    const plan = planOf(row.key)
    if (plan === 'done' || !PlanKey.safeParse(plan).success)
      throw usage(
        `row ${row.key}: ${plan} cannot be a plan's name; put every row in one plan with --plan <name>`,
        USAGE,
      )
    plans.add(plan)
    if (row.issue !== undefined) {
      const { key, issue, title, facts, ...rest } = row
      if (Object.keys(rest).length > 0)
        throw usage(`row ${key} adopts Issue ${issue} and has ${Object.keys(rest).join(', ')}`)
      const stub: PlanDoneStub = { issue, ...(title ? { title } : {}), ...(facts ? { facts } : {}) }
      files.set(`${plan}/done/${key}.yaml`, yamlOf(stub))
      done += 1
      continue
    }
    const converted = fromLegacyRow({ row })
    if (!converted.ok) throw usage(converted.message)
    files.set(`${plan}/${row.key}.yaml`, yamlOf(mapRefs(converted.value.file, stubs.toIssue)))
  }
  for (const plan of plans) {
    const front = yamlOf({ product: project, title: plan })
    files.set(`${plan}/plan.md`, `---\n${front}---\n${header ? `\n${header}\n` : ''}`)
  }
  return { files, plans: [...plans].sort(), open: rows.length - done, done }
}

/** A source row without what a row file reads as none: retired fields and defaults written out. */
function meaning(row: PlanRow, ref: (ref: string) => string): Record<string, unknown> {
  const { stable_days: _retired, checkpoint, after, after_needs, ...rest } = row
  return {
    ...rest,
    ...(checkpoint === 'gate' ? { checkpoint } : {}),
    ...(after?.length ? { after: after.map(ref) } : {}),
    ...(after_needs === 'shipped' ? { after_needs } : {}),
  }
}

/** Reads the written texts back and compares every field of every source row; one line per difference. */
function roundTrip(input: { rows: readonly PlanRow[]; files: ReadonlyMap<string, string>; project: string }): string[] {
  const { rows, files, project } = input
  const stubs = stubsOf(rows, project)
  const folder = parsePlanFolder({ files: new Map([...files].filter(([path]) => !path.endsWith('plan.md'))) })
  const mismatches = folder.problems.filter((p) => p.level === 'error').map((p) => `${p.file}: ${p.message}`)
  const byKey = new Map(folder.rows.map((row) => [row.key, row]))
  for (const source of rows) {
    const found = byKey.get(source.key)
    if (!found) {
      mismatches.push(`${source.key}: no file`)
      continue
    }
    let back: Record<string, unknown>
    if (found.done) back = { key: source.key, ...found.row }
    else {
      const legacy = toLegacyRow({ key: found.key, file: mapRefs(found.row as PlanRowFile, stubs.toKey) })
      if (!legacy.ok) {
        mismatches.push(legacy.message)
        continue
      }
      back = legacy.value
    }
    // an edge to one of two stubs of one Issue reads back as the first
    const expected = meaning(source, (ref) => stubs.toKey(stubs.toIssue(ref)))
    for (const field of new Set([...Object.keys(expected), ...Object.keys(back)]))
      if (!isDeepStrictEqual(expected[field], back[field])) mismatches.push(`${source.key}.${field}`)
  }
  return mismatches
}

/** The project the plan belongs to: `project.yaml`'s name, else the directory name of the repo's main checkout. */
async function projectName(file: string, io: Io): Promise<string> {
  const repo = dirname(dirname(file))
  const path = join(repo, 'project.yaml')
  const directory = repoNameOfCheckout(repo) ?? basename(repo)
  if (!existsSync(path)) return directory
  const read = parseYamlText(await io.readFile(path))
  if (!read.ok) throw usage(`${path}: ${read.message}`, `factory project check ${path}`)
  const name = (read.value as { name?: unknown } | null)?.name
  return typeof name === 'string' ? name : directory
}

/** Refuses a split over a folder that already holds one of the keys with another text or in another place. */
async function refuseOverwrite(out: string, split: Split, io: Io): Promise<void> {
  if (!isDirectory(out)) return
  const keyed = new Map(
    [...split.files].filter(([path]) => path.endsWith('.yaml')).map(([path, text]) => [basename(path), { path, text }]),
  )
  for (const path of new Bun.Glob('**/*.yaml').scanSync({ cwd: out })) {
    const mine = keyed.get(basename(path))
    if (mine && (mine.path !== path || (await io.readFile(join(out, path))) !== mine.text))
      throw usage(`${join(out, path)} already holds the key ${basename(path, '.yaml')}: nothing was written`)
  }
}

export function argumentsOf(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        plan: { type: 'string' },
        'by-prefix': { type: 'boolean' },
        out: { type: 'string' },
        verify: { type: 'boolean' },
        format: { type: 'string' },
      },
      allowPositionals: true,
    })
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
}

/**
 * `factory plan split`: a legacy plan file into a plan folder, offline. The round trip is compared before anything is written,
 * and the file is emptied only once the folder passes the check; `--verify` prints both counts. Without `--plan` the rows are cut by key prefix.
 */
export async function planSplitVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = argumentsOf(argv)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  if (positionals.length > 1 || (values.plan !== undefined && values['by-prefix']))
    throw usage(`usage: ${USAGE}`, USAGE)
  const base = io.cwd?.() ?? process.cwd()
  const file = resolve(base, positionals[0] ?? 'docs/plan.yaml')
  const out = values.out === undefined ? join(dirname(file), 'plan') : resolve(base, values.out)
  const show = (path: string) => relative(base, path) || '.'
  if (!existsSync(file)) throw usage(`cannot read ${show(file)}: no such file`, USAGE)
  const text = await io.readFile(file)
  const yaml = parseYamlText(text)
  const parsed = yaml.ok ? parsePlan(yaml.value, null) : yaml
  if (!parsed.ok) throw usage(`${show(file)}: ${parsed.message}`, `factory plan check ${show(file)}`)
  const { rows } = parsed.plan
  const project = await projectName(file, io)
  const split = splitPlan({
    rows,
    header: headerOf(text),
    project,
    planOf: (key) => values.plan ?? key.split('-')[0] ?? key,
  })
  const mismatches = roundTrip({ rows, files: split.files, project })
  if (mismatches.length > 0)
    throw usage(`${mismatches.length} mismatch(es), nothing was written: ${mismatches.slice(0, 20).join('; ')}`, '')
  // a folder elsewhere is a trial run: only the one beside the file takes its rows over
  const replaces = out === join(dirname(file), 'plan')
  const check = () =>
    checkFolder({
      target: { root: out, plan: null, legacy: file },
      read: (path) => io.readFile(path),
      legacyRows: [],
      project,
    })
  // an emptied file is a split already done: a second run touches nothing
  const written: string[] = []
  if (rows.length > 0) {
    await refuseOverwrite(out, split, io)
    for (const [path, content] of split.files) {
      const target = join(out, path)
      const there = existsSync(target)
      // a plan.md that is there was written by hand or by an earlier split
      if (path.endsWith('plan.md') && there) continue
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
      if (!there) written.push(target)
    }
  }
  const checked = rows.length > 0 || values.verify ? await check() : null
  const problems = checked?.problems ?? []
  const problemText = problems.map((p) => `${show(p.file)}:${p.line}:${p.column}: ${p.message}`)
  if (problems.length > 0) {
    for (const path of written) await rm(path)
    throw usage(
      `the folder does not pass the check, ${show(file)} is unchanged and nothing new is kept: ${problemText.slice(0, 20).join('; ')}`,
      '',
    )
  }
  if (rows.length > 0 && replaces) await writeFile(file, EMPTIED)
  const lines = [
    rows.length === 0
      ? `${show(file)} holds no rows: nothing to split`
      : `split: ${rows.length} rows into ${split.plans.length} plan(s) under ${show(out)}: ${split.open} open, ${split.done} done`,
    ...(rows.length > 0 && !replaces
      ? [`${show(file)} is unchanged: ${show(out)} is not the plan folder beside it`]
      : []),
    ...(values.verify && checked
      ? [
          `verify: ${rows.length} rows, ${mismatches.length} mismatches`,
          `ok: ${show(out)}, ${checked.rows} rows, ${checked.done} done`,
        ]
      : []),
  ]
  io.out(
    render(
      format,
      {
        ok: true,
        rows: rows.length,
        open: split.open,
        done: split.done,
        plans: split.plans,
        ...(values.verify ? { mismatches: mismatches.length } : {}),
      },
      lines.join('\n'),
    ),
  )
  return EXIT.ok
}
