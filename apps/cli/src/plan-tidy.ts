import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { sendPatient } from '@software-factory/client'
import { ProjectPlanModel, type PlanRowView } from '@software-factory/contract'
import { parseYamlText, PROJECT_NAME, YAML_OPTIONS } from '@software-factory/contract/plan'
import { PlanDoneFile, PlanRowFile } from '@software-factory/contract/plan-folder'
import { isMap, parseDocument } from 'yaml'
import { repoNameOfCheckout } from './checkout.ts'
import { authHint, credentialOf } from './credentials.ts'
import { EXIT, FactoryError, kindForStatus, usage } from './exit.ts'
import { DEFAULT_URL, type Io } from './operation.ts'
import { render } from './output.ts'
import { isDirectory } from './plan-folder-check.ts'
import { repoOf } from './plan-new.ts'
import { restartPatience } from './restart-wait.ts'

const USAGE = 'factory plan tidy [project] [--format json|plain]'

export function parsePlanTidyArgs(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: { format: { type: 'string' } }, allowPositionals: true })
}

/** The checkout's project: `project.yaml`'s name, else the main checkout's directory. A named other one is refused. */
async function projectOf(repo: string, named: string | undefined, io: Io): Promise<string> {
  const file = join(repo, 'project.yaml')
  const read = existsSync(file) ? parseYamlText(await io.readFile(file)) : null
  const declared = read?.ok ? (read.value as { name?: unknown } | null)?.name : undefined
  const own = typeof declared === 'string' ? declared : repoNameOfCheckout(repo)
  const project = named ?? own
  if (!project || !PROJECT_NAME.test(project)) throw usage(`usage: ${USAGE}`, USAGE)
  if (typeof declared === 'string' && declared !== project)
    throw usage(`${repo} is the project ${declared}, not ${project}: run this in a checkout of ${project}`)
  return project
}

async function planOf(project: string, io: Io): Promise<ProjectPlanModel> {
  const base = io.env.FACTORY_URL || DEFAULT_URL
  const credential = await credentialOf(io.env)
  const path = `/v1/projects/${encodeURIComponent(project)}/plan`
  const answer = await sendPatient(
    { base, method: 'GET', path, token: credential.token },
    restartPatience(io.env, (text) => io.err(text)),
  )
  if (!answer.reached)
    throw new FactoryError('network', `server unreachable at ${base}: ${answer.reason}`, {
      hint: 'is the server up? make verify checks the deployment',
    })
  if (answer.status !== 200)
    throw new FactoryError(kindForStatus(answer.status), `${path} answered ${answer.status}`, {
      ...(answer.status === 401 ? { hint: authHint(credential.failure) } : {}),
      details: { status: answer.status },
    })
  const model = ProjectPlanModel.safeParse(answer.json)
  if (!model.success)
    throw new FactoryError('contract_mismatch', `${path} did not answer the shape this CLI expects`, {
      hint: 'the server and the CLI are from different releases',
    })
  return model.data
}

/** The row file as its done file: the text as written, with `issue`, `outcome` and `closed` before `facts`. */
export function doneText(
  text: string,
  row: Pick<PlanRowView, 'issue' | 'outcome' | 'closed'>,
): { ok: true; text: string } | { ok: false; reason: string } {
  const doc = parseDocument(text, YAML_OPTIONS)
  const open = doc.errors.length === 0 ? PlanRowFile.safeParse(doc.toJS()) : null
  if (!open?.success || !isMap(doc.contents))
    return { ok: false, reason: 'the row file does not read: factory plan check' }
  const added = {
    issue: Number(row.issue?.slice('issue_'.length)),
    outcome: row.outcome,
    ...(row.closed === null ? {} : { closed: row.closed }),
  }
  const at = doc.contents.items.findIndex((pair) => String(pair.key) === 'facts')
  // a made pair carries no source range, which the parsed document's item type asks for
  const items: unknown[] = doc.contents.items
  items.splice(at, 0, ...Object.entries(added).map(([name, value]) => doc.createPair(name, value)))
  const done = PlanDoneFile.safeParse(doc.toJS())
  if (!done.success) return { ok: false, reason: `not a done row: ${done.error.issues[0]?.message ?? 'unreadable'}` }
  return { ok: true, text: doc.toString({ lineWidth: 0 }) }
}

const git = (repo: string, args: string[]): string | null => {
  const run = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  return run.status === 0 ? null : (run.stderr || run.error?.message || `git ${args[0]} failed`).trim()
}

interface Moved {
  key: string
  issue: string
  outcome: string
  to: string
}

/** Moves one closed row to its plan's `done/`, staged; a reason when it was left where it is. */
async function move(repo: string, file: string, row: PlanRowView, io: Io): Promise<Moved | string> {
  const to = join(dirname(file), 'done', basename(file))
  if (existsSync(to)) return 'done/ already holds the key'
  const made = doneText(await io.readFile(file), row)
  if (!made.ok) return made.reason
  await mkdir(dirname(to), { recursive: true })
  const failed = git(repo, ['mv', file, to])
  if (failed !== null) return failed
  await writeFile(to, made.text)
  const unstaged = git(repo, ['add', to])
  if (unstaged !== null) throw new FactoryError('general', `moved ${to}, not staged: ${unstaged}`)
  return { key: row.key, issue: row.issue ?? '', outcome: row.outcome ?? '', to: relative(repo, to) }
}

/**
 * `factory plan tidy [project]`: moves every open row file of this checkout's plan folder whose Issue is closed (as the
 * server reads it) to its plan's `done/`, with `issue`, `outcome` and `closed`. No edge is rewritten (a key stays taken and
 * resolves to its Issue) and nothing is committed: the caller commits it as a plan-only change. A rerun moves nothing.
 */
export async function planTidyVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parsePlanTidyArgs>
  try {
    parsed = parsePlanTidyArgs(argv)
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
  const format = parsed.values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  if (parsed.positionals.length > 1) throw usage(`usage: ${USAGE}`, USAGE)
  const repo = repoOf(resolve(io.cwd?.() ?? process.cwd()))
  const project = await projectOf(repo, parsed.positionals[0], io)
  const folder = join(repo, 'docs', 'plan')
  const files = isDirectory(folder) ? [...new Bun.Glob('*/*.yaml').scanSync({ cwd: folder })].sort() : []
  const closed = new Map(
    files.length === 0
      ? []
      : (await planOf(project, io)).rows
          .filter((row) => row.state === 'done' && row.plan !== null && row.issue !== null && row.outcome !== null)
          .map((row) => [row.key, row] as const),
  )
  const moved: Moved[] = []
  const skipped: { key: string; reason: string }[] = []
  for (const name of files) {
    const row = closed.get(basename(name, '.yaml'))
    if (!row) continue
    const result = await move(repo, join(folder, name), row, io)
    if (typeof result === 'string') skipped.push({ key: row.key, reason: result })
    else moved.push(result)
  }
  const lines = [
    ...moved.map((row) => `moved: ${row.to} (${row.issue} ${row.outcome})`),
    ...skipped.map((row) => `left: ${row.key}: ${row.reason}`),
    moved.length === 0
      ? 'nothing moved'
      : `${moved.length} row(s) staged: check with \`factory plan check\`, commit as a plan-only change`,
  ]
  io.out(render(format, { ok: true, project, moved, skipped }, lines.join('\n')))
  return EXIT.ok
}
