import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { PlanKey, PROJECT_NAME, parseYamlText } from '@software-factory/contract/plan'
import { parsePlanFolder, parsePlanMd, PlanLater, ROW_FIELD_ORDER } from '@software-factory/contract/plan-folder'
import { instantiate, parseTemplate } from '@software-factory/contract/plan-template'
import { stringify } from 'yaml'
import cutoverTemplate from '../../../templates/cutover.yaml' with { type: 'text' }
import expandContractTemplate from '../../../templates/expand-contract.yaml' with { type: 'text' }
import libraryReleaseTemplate from '../../../templates/library-release.yaml' with { type: 'text' }
import readTemplate from '../../../templates/read.yaml' with { type: 'text' }
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { render } from './output.ts'
import { isDirectory, oneSentence } from './plan-folder-check.ts'

const USAGE =
  'factory plan new <project>/<plan> --name <words> --outcome <sentence> [--about <project> ...] [--later [--window YYYY-MM[..YYYY-MM]] [--when <words>] [--after <project>/<plan> ...]] [--template <name> --var k=v ...] [--format json|plain]'

/** The templates this CLI carries, as the text its stamp is taken from. */
export const TEMPLATES: Readonly<Record<string, string>> = {
  read: readTemplate,
  'library-release': libraryReleaseTemplate,
  'expand-contract': expandContractTemplate,
  cutover: cutoverTemplate,
}

export const stampOf = (name: string, text: string): string =>
  `${name}@${new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 7)}`

interface PlanWords {
  name?: string
  outcome?: string
  about?: string[]
  later?: PlanLater
}

/** The `later` block the flags name; a bad window, `when` or `after` is refused. */
export function laterBlockOf(values: { window?: string; when?: string; after?: string[] }, line = USAGE): PlanLater {
  const { window, when, after } = values
  const [from, to, ...rest] = window?.split('..') ?? []
  if (rest.length > 0) throw usage(`--window takes YYYY-MM or YYYY-MM..YYYY-MM, got: ${window}`, line)
  const block = PlanLater.safeParse({
    ...(window === undefined ? {} : { window: { from, ...(to === undefined ? {} : { to }) } }),
    ...(when === undefined ? {} : { when }),
    ...(after === undefined ? {} : { after }),
  })
  if (!block.success) {
    const problems = block.error.issues.map((issue) => `--${String(issue.path[0])}: ${issue.message}`)
    throw usage(problems.join('; '), line)
  }
  return block.data
}

/** A new plan's `plan.md`: what it cannot know is a prompt in a comment, so the file passes the check as written. */
function planMd(project: string, { name, outcome, about = [project], later }: PlanWords): string {
  if (name === undefined || outcome === undefined)
    throw usage('a new plan needs --name <one to three words> and --outcome <one sentence>', USAGE)
  const front = {
    product: project,
    name,
    about: [...new Set(about)],
    outcome,
    title: outcome,
    ...(later ? { later } : {}),
  }
  const text = `---
${stringify(front, { lineWidth: 0 })}# appetite: {usd: <dollars>, days: <days>}
# decided:
#   - {date: <yyyy-mm-dd>, words: <what the owner settled, in his words>}
# chunks:
#   <chunk name>: [<row-key segment>, <row-key segment>]
---

<Why this plan, in the owner's words, and what is out of scope.>
`
  const parsed = parsePlanMd(text)
  if (!parsed.ok) throw usage(`nothing was written: ${parsed.message}`, USAGE)
  if (!oneSentence(parsed.front.outcome ?? '')) throw usage('--outcome takes one sentence on one line', USAGE)
  return text
}

const rowText = (file: Record<string, unknown>): string =>
  stringify(
    Object.fromEntries(ROW_FIELD_ORDER.filter((name) => file[name] !== undefined).map((name) => [name, file[name]])),
    { lineWidth: 0, aliasDuplicateObjects: false },
  )

/** The nearest directory at or above `from` that is a repo or holds a `project.yaml`; else `from`. */
export const repoOf = (from: string): string => {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'project.yaml')) || existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return from
  }
}

/** Refuses to write one project's plan into another's checkout; a repo that names no project takes any. */
export async function refuseOtherProject(repo: string, project: string, io: Io): Promise<void> {
  const path = join(repo, 'project.yaml')
  if (!existsSync(path)) return
  const read = parseYamlText(await io.readFile(path))
  const name = read.ok ? (read.value as { name?: unknown } | null)?.name : undefined
  if (typeof name === 'string' && name !== project)
    throw usage(`${repo} is the project ${name}, not ${project}: run this in a checkout of ${project}`)
}

/** The plan folder's texts and the keys of the legacy file: a key is used once across all of them. */
async function existing(repo: string, io: Io) {
  const root = join(repo, 'docs', 'plan')
  const files = new Map<string, string>()
  if (isDirectory(root))
    for (const name of new Bun.Glob('**/*.yaml').scanSync({ cwd: root }))
      files.set(join(root, name), await io.readFile(join(root, name)))
  const legacyFile = join(repo, 'docs', 'plan.yaml')
  const legacyKeys: string[] = []
  if (existsSync(legacyFile)) {
    const read = parseYamlText(await io.readFile(legacyFile))
    if (!read.ok) throw usage(`${legacyFile}: ${read.message}`, `factory plan check ${legacyFile}`)
    const rows = (read.value as { rows?: unknown } | null)?.rows
    if (Array.isArray(rows))
      for (const row of rows as ({ key?: unknown } | null)[]) if (typeof row?.key === 'string') legacyKeys.push(row.key)
  }
  return { root, files, legacyKeys }
}

export function argumentsOf(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        name: { type: 'string' },
        outcome: { type: 'string' },
        about: { type: 'string', multiple: true },
        template: { type: 'string' },
        var: { type: 'string', multiple: true },
        later: { type: 'boolean' },
        window: { type: 'string' },
        when: { type: 'string' },
        after: { type: 'string', multiple: true },
        format: { type: 'string' },
      },
      allowPositionals: true,
    })
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
}

export function targetOf(positionals: readonly string[], line = USAGE): { project: string; plan: string } {
  const [project = '', plan = '', ...rest] = (positionals[0] ?? '').split('/')
  const named = PROJECT_NAME.test(project) && plan !== 'done' && PlanKey.safeParse(plan).success
  if (positionals.length !== 1 || rest.length > 0 || !named) throw usage(`usage: ${line}`, line)
  return { project, plan }
}

function varsOf(given: readonly string[]): [string, string][] {
  return given.map((entry) => {
    const at = entry.indexOf('=')
    if (at < 1) throw usage(`--var takes name=value, got: ${entry}`, USAGE)
    return [entry.slice(0, at), entry.slice(at + 1)]
  })
}

/** The row files a template makes for this plan, checked beside the folder's before anything is written. */
function templateRows(input: {
  name: string
  plan: string
  vars: [string, string][]
  folder: Awaited<ReturnType<typeof existing>>
}) {
  const { name, plan, vars, folder } = input
  const text = Object.hasOwn(TEMPLATES, name) ? TEMPLATES[name] : undefined
  if (text === undefined) throw usage(`no template ${name}; there is ${Object.keys(TEMPLATES).join(', ')}`, USAGE)
  const parsed = parseTemplate(text)
  if (!parsed.ok) throw usage(`templates/${name}.yaml: ${parsed.message}`, '')
  const taken = new Set([...folder.legacyKeys, ...[...folder.files.keys()].map((path) => basename(path, '.yaml'))])
  const made = instantiate({ template: parsed.template, plan, stamp: stampOf(name, text), vars, taken })
  if (!made.ok) throw usage(made.message, USAGE)
  const files = new Map(made.rows.map((row) => [join(folder.root, plan, `${row.key}.yaml`), rowText({ ...row.file })]))
  const check = (all: Map<string, string>) => parsePlanFolder({ files: all, legacyKeys: folder.legacyKeys }).problems
  const found = check(new Map([...folder.files, ...files]))
  // a cycle a new row closes may be named on a file that was there: any error the folder did not have refuses
  const before = new Set(check(folder.files).map((p) => `${p.file}: ${p.message}`))
  const errors = found.filter((p) => p.level === 'error' && !before.has(`${p.file}: ${p.message}`))
  if (errors.length > 0)
    throw usage(`nothing was written: ${errors.map((p) => `${basename(p.file)}: ${p.message}`).join('; ')}`, USAGE)
  const warnings = found.filter((p) => files.has(p.file)).map((p) => p.message)
  return { files, renamed: made.renamed, warnings }
}

/**
 * `factory plan new`: a plan's folder with its `plan.md`, and with `--template` the template's rows as files, offline. A
 * `plan.md` that is there is kept; a row never overwrites one, a taken key gets the next free suffix.
 */
export async function planNewVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = argumentsOf(argv)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  const { project, plan } = targetOf(positionals)
  const vars = varsOf(values.var ?? [])
  if (values.template === undefined && vars.length > 0) throw usage('--var needs --template', USAGE)
  const { name, outcome, about, window, when, after } = values
  if (!values.later && [window, when, after].some((value) => value !== undefined))
    throw usage('--window, --when and --after need --later', USAGE)
  const later = values.later ? laterBlockOf({ window, when, after }) : undefined
  const base = io.cwd?.() ?? process.cwd()
  const repo = repoOf(resolve(base))
  await refuseOtherProject(repo, project, io)
  const folder = await existing(repo, io)
  const made = values.template === undefined ? null : templateRows({ name: values.template, plan, vars, folder })
  const md = join(folder.root, plan, 'plan.md')
  const show = (path: string) => relative(base, path)
  if (made === null && existsSync(md))
    throw usage(`${show(md)} is there already; add rows with --template <name>`, USAGE)
  if (existsSync(md) && [name, outcome, about, later].some((value) => value !== undefined))
    throw usage(
      `${show(md)} is there already: --name, --outcome, --about and --later are for a new plan, edit the file`,
      USAGE,
    )
  const files = new Map([
    ...(existsSync(md) ? [] : [[md, planMd(project, { name, outcome, about, later })] as const]),
    ...(made?.files ?? []),
  ])
  await mkdir(join(folder.root, plan), { recursive: true })
  for (const [path, text] of files) await writeFile(path, text, { flag: 'wx' })
  const written = [...files.keys()].map(show)
  const renamed = made?.renamed ?? []
  const warnings = made?.warnings ?? []
  const lines = [
    ...written.map((path) => `wrote: ${path}`),
    ...renamed.map(({ from, to }) => `key ${from} is taken: written as ${to}`),
    ...warnings.map((message) => `warning: ${message}`),
  ]
  io.out(render(format, { ok: true, plan, written, renamed, warnings }, lines.join('\n')))
  return EXIT.ok
}
