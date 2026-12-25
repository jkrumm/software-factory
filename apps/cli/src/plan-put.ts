import { existsSync, rmSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { PlanKey } from '@software-factory/contract/plan'
import { EXIT, FactoryError, usage } from './exit.ts'
import { mergerOfCheckout } from './land.ts'
import type { Io } from './operation.ts'
import { render } from './output.ts'
import { checkFolder } from './plan-folder-check.ts'
import { legacyRows } from './plan-later.ts'
import { targetOf } from './plan-new.ts'

const USAGE = 'factory plan put <project>/<plan> <key> --row @file|- [--dry-run] [--format json|plain]'

/** How often a land whose push lost a race with another push is run again. */
const LANDS = 3
const FETCHES = 3
const GIT_MS = 120_000
const SIGNALS = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const

interface Ran {
  code: number
  out: string
  err: string
}

/** The commands of one put: a signal reaches the running one, and no further one starts but the clean-up's. */
class Commands {
  signal: NodeJS.Signals | undefined
  private running: Bun.Subprocess | undefined

  constructor(private readonly io: Io) {}

  readonly stop = (signal: NodeJS.Signals): void => {
    this.signal = signal
    this.running?.kill(signal)
  }

  /** `show`: the command's output is this command's progress, so it goes to stderr as it comes. */
  async run(cmd: string[], options: { cwd?: string; show?: boolean; timeout?: number; cleanup?: boolean } = {}) {
    if (this.signal && !options.cleanup) throw new FactoryError('general', `stopped by ${this.signal}`)
    const env = { ...this.io.env }
    const child = Bun.spawn(cmd, {
      cwd: options.cwd,
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      ...(options.timeout ? { timeout: options.timeout } : {}),
    })
    this.running = child
    const read = async (stream: ReadableStream<Uint8Array>, sink: { text: string }) => {
      const decoder = new TextDecoder()
      for await (const chunk of stream) {
        const text = decoder.decode(chunk, { stream: true })
        sink.text += text
        if (options.show) this.io.err(text)
      }
    }
    const out = { text: '' }
    const err = { text: '' }
    const drained = Promise.all([read(child.stdout, out), read(child.stderr, err)])
    const code = await child.exited
    // a grandchild that outlives the command keeps its pipes open: what it printed is read, its end is not waited for
    await Promise.race([drained, Bun.sleep(this.signal ? 200 : 5000)])
    this.running = undefined
    if (this.signal && !options.cleanup) throw new FactoryError('general', `stopped by ${this.signal}`)
    return { code, out: out.text, err: err.text } satisfies Ran
  }

  /** A command whose failure ends the put, with its own words. */
  async must(cmd: string[], options: Parameters<Commands['run']>[1] = {}): Promise<string> {
    const ran = await this.run(cmd, { timeout: GIT_MS, ...options })
    if (ran.code !== 0)
      throw new FactoryError(
        'general',
        `${cmd.join(' ')} failed (exit ${ran.code}): ${(ran.err || ran.out).trim().split('\n').slice(-5).join(' ')}`,
      )
    return ran.out
  }

  async json<T>(cmd: string[]): Promise<T> {
    const out = await this.must([...cmd, '--format', 'json'])
    try {
      return JSON.parse(out) as T
    } catch {
      throw new FactoryError('contract_mismatch', `${cmd.join(' ')} answered no JSON: ${out.slice(0, 200)}`)
    }
  }
}

interface ShownRow {
  key: string
  state: string
  reason: string | null
  issue: string | null
}

export function argumentsOf(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: { row: { type: 'string' }, 'dry-run': { type: 'boolean' }, format: { type: 'string' } },
      allowPositionals: true,
    })
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
}

async function rowTextOf(given: string | undefined, io: Io): Promise<string> {
  if (given === undefined || (given !== '-' && !given.startsWith('@')))
    throw usage('--row takes @<file> or - for stdin', USAGE)
  let text: string
  try {
    text = given === '-' ? await io.stdin() : await io.readFile(given.slice(1))
  } catch (error) {
    throw usage(`--row: ${error instanceof Error ? error.message : String(error)}`, USAGE)
  }
  if (text.trim() === '') throw usage('--row is empty', USAGE)
  return text.endsWith('\n') ? text : `${text}\n`
}

/** A row whose Issue a lead has had is that lead's: changing its file would change what it was told to build. */
async function refuseStarted(commands: Commands, project: string, key: string): Promise<void> {
  const plan = await commands.json<{ rows: ShownRow[] }>(['factory', 'plan', 'show', project])
  const issue = plan.rows.find((row) => row.key === key)?.issue
  if (!issue) return
  const number = issue.replace(/^issue_/, '')
  const shown = await commands.json<{ lead: string | null; insights: { attempts: number } | null }>([
    'factory',
    'issue',
    'show',
    number,
  ])
  if (shown.lead === null && !shown.insights?.attempts) return
  throw usage(
    `${project} row ${key} is Issue ${number}, which a lead has started: tell that Issue what changes`,
    '',
    `factory issue note ${number} "<what changes>"`,
  )
}

/** Lands the branch's one commit; a push that lost a race is landed again, as `land` says itself. */
async function land(commands: Commands, project: string, cwd: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const ran = await commands.run(['factory', 'land', '--project', project], { cwd, show: true })
    if (ran.code === 0) return
    if (attempt < LANDS && ran.err.includes('land: push: refused')) continue
    const refused = ran.err.split('\n').filter((line) => /^land: .*(refused|next)/.test(line))
    throw new FactoryError(
      'general',
      `nothing landed: factory land exited ${ran.code}${refused.length > 0 ? `: ${refused.join(' ')}` : ''}`,
    )
  }
}

/** Two puts at once fetch one checkout, and git refuses the second's ref lock: a moment later it reads. */
async function fetchBase(commands: Commands, repo: string, base: string): Promise<void> {
  const cmd = ['git', '-C', repo, 'fetch', '--quiet', 'origin', base]
  for (let attempt = 1; attempt < FETCHES; attempt++) {
    if ((await commands.run(cmd, { timeout: GIT_MS })).code === 0) return
    await Bun.sleep(attempt * 500)
  }
  await commands.must(cmd)
}

/** The work of one put in its own worktree of the default branch; the checkout's files are never touched. */
async function put(
  commands: Commands,
  io: Io,
  input: { project: string; plan: string; key: string; text: string; dryRun: boolean; format: 'json' | 'plain' },
  scratch: { dir?: string; repo?: string; branch: string },
): Promise<number> {
  const { project, plan, key, text, dryRun, format } = input
  const shown = await commands.json<{ repo?: string | null; branch?: string | null }>([
    'factory',
    'project',
    'show',
    project,
  ])
  const repo = shown.repo
  if (!repo || !existsSync(repo))
    throw usage(`no checkout of ${project} on this host`, '', `factory project show ${project}`)
  const base = shown.branch?.replace(/^origin\//, '')
  if (!base) throw usage(`the default branch of ${project} is not known`, '', `factory project show ${project}`)
  await fetchBase(commands, repo, base)
  if ((await mergerOfCheckout(repo, base, io)) === 'person')
    throw usage(
      `${project} leaves the merge to a person: a row lands there by pull request. Commit docs/plan/${plan}/${key}.yaml on a branch and open one`,
    )

  scratch.repo = repo
  scratch.dir = await mkdtemp(join(tmpdir(), 'plan-put-'))
  const tree = join(scratch.dir, 'tree')
  await commands.must([
    'git',
    '-C',
    repo,
    'worktree',
    'add',
    '--quiet',
    '--no-track',
    '-b',
    scratch.branch,
    tree,
    `origin/${base}`,
  ])
  // the repo's own git hooks may need its dependencies, which a new worktree does not have
  if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'))

  const root = join(tree, 'docs', 'plan')
  const folder = join(root, plan)
  const file = join(folder, `${key}.yaml`)
  const path = relative(tree, file)
  if (!existsSync(join(folder, 'plan.md')))
    throw usage(
      `no plan ${project}/${plan} on ${base}: docs/plan/${plan}/plan.md is not there`,
      '',
      `factory plan new ${project}/${plan} --name <words> --outcome <sentence>`,
    )
  if (existsSync(join(folder, 'done', `${key}.yaml`)))
    throw usage(`${key} is done (docs/plan/${plan}/done/${key}.yaml): a new step takes a new key`)
  const before = existsSync(file) ? await io.readFile(file) : null
  const result = before === null ? 'added' : before === text ? 'unchanged' : 'changed'
  if (result === 'unchanged') return answer(io, format, { project, plan, key, result, dryRun })
  await refuseStarted(commands, project, key)

  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text)
  const legacy = join(tree, 'docs', 'plan.yaml')
  const checked = await checkFolder({
    target: { root, plan: folder, legacy },
    read: (at) => io.readFile(at),
    legacyRows: await legacyRows(legacy, io),
    project,
  })
  if (checked.problems.length > 0) {
    for (const problem of checked.problems)
      io.err(`${relative(tree, problem.file)}:${problem.line}: ${problem.message}\n`)
    throw usage(`nothing was written: ${checked.problems.length} problem(s) in the plan folder`)
  }
  if (dryRun) return answer(io, format, { project, plan, key, result, dryRun })

  await commands.must(['git', '-C', tree, 'add', '--', path])
  const verb = result === 'added' ? 'add' : 'change'
  await commands.must(['git', '-C', tree, 'commit', '--quiet', '-m', `docs(plan): ${verb} ${plan}/${key}`])
  await land(commands, project, tree)
  const commit = (await commands.must(['git', '-C', tree, 'rev-parse', 'HEAD'])).trim()

  // the row is landed: a server that cannot be asked leaves its state unknown, never a failed put
  let row: { state: string; reason: string | null } | undefined
  try {
    await commands.must(['factory', 'project', 'sync', '--fetch', 'true', '--landed', `${project}/${plan}/${key}`])
    const read = await commands.json<{ rows: ShownRow[] }>(['factory', 'plan', 'show', project])
    const found = read.rows.find((each) => each.key === key)
    if (found) row = { state: found.state, reason: found.reason }
  } catch (error) {
    io.err(`plan put: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  if (!row)
    io.err(
      `plan put: ${commit.slice(0, 9)} is landed, the row's state is not read: factory project sync --fetch true --landed ${project}/${plan}/${key}\n`,
    )
  return answer(io, format, { project, plan, key, result, dryRun, commit, row: row ?? null })
}

function answer(
  io: Io,
  format: 'json' | 'plain',
  made: {
    project: string
    plan: string
    key: string
    result: 'added' | 'changed' | 'unchanged'
    dryRun: boolean
    commit?: string
    row?: { state: string; reason: string | null } | null
  },
): number {
  const { plan, key, result, dryRun, commit, row } = made
  const lines = [
    `${dryRun && result !== 'unchanged' ? 'would be ' : ''}${result}: ${plan}/${key}`,
    ...(commit ? [`commit: ${commit}`] : []),
    ...(commit ? [row ? `row: ${row.state}${row.reason ? `, ${row.reason}` : ''}` : 'row: state not read'] : []),
  ]
  io.out(render(format, { ok: true, ...made }, lines.join('\n')))
  return EXIT.ok
}

/**
 * `factory plan put`: one row of a plan, added or changed and landed with the caller's own git access, from a temporary
 * worktree of the project's default branch. The worktree and its branch are removed however it ends.
 */
export async function planPutVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = argumentsOf(argv)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  const [target = '', key = '', ...rest] = positionals
  const { project, plan } = targetOf([target], USAGE)
  if (rest.length > 0 || !PlanKey.safeParse(key).success) throw usage(`usage: ${USAGE}`, USAGE)
  const text = await rowTextOf(values.row, io)
  const commands = new Commands(io)
  const scratch: { dir?: string; repo?: string; branch: string } = {
    branch: `plan-put/${key}-${crypto.randomUUID().slice(0, 8)}`,
  }
  for (const signal of SIGNALS) process.on(signal, commands.stop)
  try {
    return await put(commands, io, { project, plan, key, text, dryRun: values['dry-run'] === true, format }, scratch)
  } catch (error) {
    if (!commands.signal) throw error
    io.err(`plan put: stopped by ${commands.signal}\n`)
    return 128 + constants.signals[commands.signal]
  } finally {
    await cleanUp(commands, io, scratch)
    for (const signal of SIGNALS) process.off(signal, commands.stop)
  }
}

async function cleanUp(commands: Commands, io: Io, scratch: { dir?: string; repo?: string; branch: string }) {
  const { dir, repo, branch } = scratch
  if (!dir || !repo) return
  const tree = join(dir, 'tree')
  // the link first: removing the worktree must never reach the checkout's dependencies
  rmSync(join(tree, 'node_modules'), { force: true })
  for (const cmd of [
    ['git', '-C', repo, 'worktree', 'remove', '--force', tree],
    ['git', '-C', repo, 'branch', '--quiet', '-D', branch],
  ]) {
    const ran = await commands.run(cmd, { cleanup: true, timeout: GIT_MS })
    if (ran.code !== 0) io.err(`plan put: left behind: ${cmd.join(' ')} failed: ${ran.err.trim()}\n`)
  }
  await rm(dir, { recursive: true, force: true })
}
