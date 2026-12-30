import { existsSync, symlinkSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { parseYamlText } from '@software-factory/contract/plan'
import { EXIT, FactoryError, usage } from './exit.ts'
import { mergerOfCheckout } from './land.ts'
import type { Io } from './operation.ts'
import { checkFolder } from './plan-folder-check.ts'
import { legacyRows } from './plan-later.ts'

/** What both forms of `plan put` share: their commands, the temporary worktree and the land of its commit. */

/** How often a land whose push lost a race with another push is run again. */
const LANDS = 3
const FETCHES = 3
export const GIT_MS = 120_000
interface Ran {
  code: number
  out: string
  err: string
}

const failed = (cmd: readonly string[], ran: Ran): FactoryError =>
  new FactoryError(
    'general',
    `${cmd.join(' ')} failed (exit ${ran.code}): ${(ran.err || ran.out).trim().split('\n').slice(-5).join(' ')}`,
  )

/** The commands of one put: a signal reaches the running one, and no further one starts but the clean-up's. */
export class Commands {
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
    if (ran.code !== 0) throw failed(cmd, ran)
    return ran.out
  }

  /** A command the caller's role may be refused: false then, and its refusal is not printed. */
  async allowed(cmd: string[]): Promise<{ out: string } | false> {
    const ran = await this.run(cmd, { timeout: GIT_MS })
    if (ran.code === EXIT.auth) return false
    if (ran.code !== 0) throw failed(cmd, ran)
    return { out: ran.out }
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

export interface ShownRow {
  key: string
  state: string
  reason: string | null
  issue: string | null
}

/** The number of the row's Issue when a lead has had it and the Issue is still open, else null. */
export async function startedIssue(commands: Commands, issue: string | null | undefined): Promise<string | null> {
  if (!issue) return null
  const number = issue.replace(/^issue_/, '')
  const shown = await commands.json<{
    state: string
    lead: string | null
    sessions: readonly { terminal: { id: string } | null }[]
  }>(['factory', 'issue', 'show', number])
  if (shown.state === 'closed') return null
  // a session whose terminal is set is one that opened: the start writes the terminal with started_at, and a tried attempt has neither
  const opened = shown.sessions.some((session) => session.terminal !== null)
  return shown.lead === null && !opened ? null : number
}

/** Checks the plan folder as written in the put's tree; a problem is printed by file and line, and nothing is landed. */
export async function refuseBrokenPlan(
  io: Io,
  { tree, project, plan }: { tree: string; project: string; plan: string },
): Promise<void> {
  const root = join(tree, 'docs', 'plan')
  const legacy = join(tree, 'docs', 'plan.yaml')
  const checked = await checkFolder({
    target: { root, plan: join(root, plan), legacy },
    read: (at) => io.readFile(at),
    legacyRows: await legacyRows(legacy, io),
    project,
  })
  if (checked.problems.length === 0) return
  for (const problem of checked.problems)
    io.err(`${relative(tree, problem.file)}:${problem.line}: ${problem.message}\n`)
  throw usage(`nothing was written: ${checked.problems.length} problem(s) in the plan folder`)
}

/** Lands the branch's one commit; a push that lost a race is landed again, as `land` says itself. */
export async function land(commands: Commands, project: string, cwd: string): Promise<void> {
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

export interface Scratch {
  dir?: string
  repo?: string
  branch: string
}

interface ShownProject {
  repo?: string | null
  branch?: string | null
  source?: string
  work?: boolean
  closedPlans?: string[]
}

/**
 * A chat's agent lands nothing in a work repo. The server refuses its writes there, but the push is this process's own, so
 * a project that does not say it is none is refused.
 */
function refuseWork(io: Io, project: string, shown: ShownProject): void {
  if (io.env.FACTORY_THREAD && shown.work !== false)
    throw usage(`${project} is a work repo: the agent of a chat lands no plan there`)
}

/** A row's `repo:` is where the planning pass files its Issue, as the factory: a chat names no work repo there either. */
export async function refuseWorkRows(
  commands: Commands,
  io: Io,
  project: string,
  rows: readonly string[],
): Promise<void> {
  if (!io.env.FACTORY_THREAD) return
  const named = rows.flatMap((text) => {
    const parsed = parseYamlText(text)
    const repo = parsed.ok ? (parsed.value as { repo?: unknown } | null)?.repo : undefined
    return typeof repo === 'string' && repo !== project ? [repo] : []
  })
  for (const repo of new Set(named)) {
    refuseWork(io, repo, await commands.json<ShownProject>(['factory', 'project', 'show', repo]))
  }
}

/**
 * A temporary worktree of the project's default branch, on the branch of `scratch`; the checkout's files are never
 * touched. A repo whose merge is a person's is refused first, by name.
 */
export async function openTree(
  commands: Commands,
  io: Io,
  input: { project: string; plan: string },
  scratch: Scratch,
): Promise<{ tree: string; base: string }> {
  const { project, plan } = input
  const shown = await commands.json<ShownProject>(['factory', 'project', 'show', project])
  refuseWork(io, project, shown)
  // a closed plan files nothing, ever: refused before anything is written
  if (shown.closedPlans?.includes(`${project}/${plan}`))
    throw usage(`plan ${project}/${plan} is closed: that is final; land the work as a new plan`)
  const repo = shown.repo
  if (!repo || !existsSync(repo))
    throw usage(`no checkout of ${project} on this host`, '', `factory project show ${project}`)
  const base = shown.branch?.replace(/^origin\//, '')
  if (!base) throw usage(`the default branch of ${project} is not known`, '', `factory project show ${project}`)
  await fetchBase(commands, repo, base)
  if ((await mergerOfCheckout(repo, base, io)) === 'person')
    throw usage(
      `${project} leaves the merge to a person: a row lands there by pull request. Commit docs/plan/${plan}/ on a branch and open one`,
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
  return { tree, base }
}
