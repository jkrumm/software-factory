import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parsePlan, parseYamlText } from '@software-factory/contract/plan'
import type { PlanLater } from '@software-factory/contract/plan-folder'
import { isMap, parseDocument, stringify } from 'yaml'
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { render } from './output.ts'
import { checkFolder } from './plan-folder-check.ts'
import { refuseOtherProject, repoOf, targetOf } from './plan-new.ts'

const USAGE = 'factory plan promote <project>/<plan> [--format json|plain]'

const FRONTMATTER = /^(---[ \t]*\r?\n)([\s\S]*?\r?\n)(---[ \t]*(?:\r?\n[\s\S]*)?)$/

/**
 * `plan.md` with its `later` block set to `block`, or removed on null. Only the lines of the block change: the parsed
 * document says where they are, so every other byte and comment stays. Null: no frontmatter map to edit.
 */
export function setLater(text: string, block: PlanLater | null): string | null {
  const [, open, front, rest] = FRONTMATTER.exec(text) ?? []
  if (open === undefined || front === undefined || rest === undefined) return null
  const doc = parseDocument(front)
  if (doc.errors.length > 0 || !isMap(doc.contents) || doc.contents.flow) return null
  const pair = doc.contents.items.find((item) => String(item.key) === 'later')
  const written = block === null ? '' : stringify({ later: block }, { lineWidth: 0 })
  if (pair === undefined) return `${open}${front}${written}${rest}`
  const [from] = (pair.key as { range: [number, number, number] }).range
  const [, to] = (pair.value as { range: [number, number, number] }).range
  // a block's value may end past its last newline; a scalar or flow value ends on its line
  const end = front[to - 1] === '\n' ? to : front.indexOf('\n', to) + 1
  return `${open}${front.slice(0, front.lastIndexOf('\n', from) + 1)}${written}${front.slice(end)}${rest}`
}

/** The rows of the `plan.yaml` beside the folder, whose keys and edges the folder's rows may name. */
async function legacyRows(file: string, io: Io) {
  if (!existsSync(file)) return []
  const yaml = parseYamlText(await io.readFile(file))
  const parsed = yaml.ok ? parsePlan(yaml.value, null) : yaml
  if (!parsed.ok) throw usage(`${file}: ${parsed.message}`, '', `factory plan check ${file}`)
  return parsed.plan.rows
}

/**
 * `factory plan promote`: ends a later plan by removing the block from its `plan.md`, offline. The folder check runs on the
 * result first, and an error writes nothing.
 */
export async function planPromoteVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = argumentsOf(argv)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  const { project, plan } = targetOf(positionals, USAGE)
  const base = io.cwd?.() ?? process.cwd()
  const repo = repoOf(resolve(base))
  await refuseOtherProject(repo, project, io)
  const root = join(repo, 'docs', 'plan')
  const md = join(root, plan, 'plan.md')
  const show = (path: string) => relative(base, path)
  const refused = (message: string) => usage(message, '', `factory plan show ${project}/${plan}`)
  if (!existsSync(md)) throw refused(`no plan ${project}/${plan} here: ${show(md)} is not there`)
  const text = await io.readFile(md)
  const next = setLater(text, null)
  if (next === null) throw refused(`${show(md)} has no frontmatter to edit`)
  if (next === text) throw refused(`${project}/${plan} is not later: ${show(md)} has no later block`)
  const legacy = join(repo, 'docs', 'plan.yaml')
  const checked = await checkFolder({
    target: { root, plan: join(root, plan), legacy },
    read: (path) => (path === md ? Promise.resolve(next) : io.readFile(path)),
    legacyRows: await legacyRows(legacy, io),
    project,
  })
  if (checked.problems.length > 0) {
    const problems = checked.problems.map((p) => `${show(p.file)}:${p.line}: ${p.message}`)
    throw usage(`nothing was written: ${problems.slice(0, 10).join('; ')}`, '', `factory plan check ${show(root)}`)
  }
  await writeFile(md, next)
  const written = show(md)
  const commit = `git commit -m 'docs(plan): promote ${project}/${plan}' -- ${written}`
  const push = 'git push'
  const sync = 'factory project sync --fetch true'
  const lines = [`wrote: ${written}`, `commit: ${commit}`, `push: ${push}`, `sync: ${sync}`]
  io.out(render(format, { ok: true, plan, written: [written], commit, push, sync }, lines.join('\n')))
  return EXIT.ok
}

export function argumentsOf(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options: { format: { type: 'string' } }, allowPositionals: true })
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
}
