import { join } from 'node:path'
import { offMiniStep } from '@software-factory/contract/project'

/**
 * The full gate off the mini: `checks.offMini` of the default branch's project.yaml, run on the step hosts by `factory land`
 * beside a CI run whose jobs wait for a runner, and counted per step (docs/operations.md "Merging"). Each step is
 * `factory slot run --off-mini`, so none ever runs on the mini; they run over a worktree of their own, detached on exactly
 * the head.
 */

/** One step of the gate as land runs it: the step's name, its make target, the `VAR=value` words and the CI jobs. */
export interface GateStep {
  step: string
  make: string
  vars: string[]
  /** the CI jobs that hold the same tests; none: the step host alone proves it */
  jobs: string[]
}

/** A check of the head as `gh pr checks` reports it, its bucket settled where the whole run is. */
export interface JobCheck {
  name: string
  bucket: string
  state?: string | undefined
}

/** Where the proof runs; asked for once, when the first step is due. */
export interface ProofHost {
  /** the lead's worktree */
  root: string
  /** the main checkout: the proof's worktree sits under it, where the factory knows the project */
  main: string
  name: string
  head: string
  project: string
  env: Readonly<Record<string, string | undefined>>
  /** called each time a step ends */
  settled: () => void
}

/**
 * make's exit for a failed recipe, the only red there is: `slot run` hands it through, and every other code (75 no host ran
 * it, a limit's kill, a command that could not start, a CLI failure) judged nothing.
 */
const MAKE_FAILED = 2
const TAIL_LINES = 40
const KILL_AFTER_MS = 30_000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * The gate a project file names; undefined where it names none, or one entry is not a step declared `remote: true`
 * (`factory project check` refuses such a file): the land then waits for CI.
 */
export function gateOf(doc: unknown): GateStep[] | undefined {
  if (!isRecord(doc) || !isRecord(doc.checks) || !isRecord(doc.steps)) return undefined
  const named = doc.checks.offMini
  if (!Array.isArray(named) || named.length === 0) return undefined
  const gate: GateStep[] = []
  for (const entry of named) {
    const long = isRecord(entry) ? entry : { step: entry, jobs: [] }
    const { jobs } = long
    if (typeof long.step !== 'string' || !Array.isArray(jobs) || !jobs.every((job) => typeof job === 'string'))
      return undefined
    const { step, vars } = offMiniStep(long.step)
    const declared = doc.steps[step]
    if (!isRecord(declared) || declared.remote !== true) return undefined
    gate.push({ step, make: typeof declared.make === 'string' ? declared.make : step, vars, jobs })
  }
  return gate
}

const labelOf = ({ step, vars }: GateStep): string => [step, ...vars].join(' ')

interface Running {
  kill(signal: NodeJS.Signals): void
  exited: Promise<number>
}

/** A step started on a step host; `dropped` once nobody waits for its answer. */
interface Started {
  proc: Running
  outcome: 'running' | 'green' | 'failed' | 'dropped'
  ended: Promise<void>
}

/** The gate of one head: each step started at most once, all stopped (the worktree removed) by whoever waited. */
export class OffMiniProof {
  private readonly started = new Map<GateStep, Started>()
  private readonly news: { step: GateStep; line: string }[] = []
  /** how long each CI job, and under `undefined` any job of the run, was seen waiting for a runner */
  private readonly waitedMs = new Map<string | undefined, number>()
  private queued = new Set<string | undefined>()
  private green = new Set<string>()
  private polledAt: number | undefined
  private host: (ProofHost & { path: string }) | undefined
  /** no step starts any more: the head may not be proven this way, or a step only the step hosts can prove did not pass */
  private closed = false
  private stopping = false

  constructor(private readonly gate: readonly GateStep[]) {}

  /**
   * One poll of the CI wait: starts the steps whose CI jobs have waited `after` ms for a runner, drops those whose jobs
   * turned green, and says whether every step of the gate is proven, at least one of them on a step host.
   */
  async advance(input: {
    /** the head's checks as this poll read them; undefined: they were not read, the last read stands */
    checks: readonly JobCheck[] | undefined
    /** the CI run of the head has not completed, as last read */
    open: boolean
    after: number
    host: () => Promise<ProofHost | null>
    say: (line: string) => void
  }): Promise<boolean> {
    if (this.gate.length === 0) return false
    this.read(input.checks, input.open)
    for (const [step, run] of this.started) {
      if (run.outcome !== 'running' || !this.greenInCi(step)) continue
      input.say(`ci: step ${labelOf(step)} is green in CI: its run on the step hosts is stopped`)
      this.drop(run)
    }
    for (const { step, line } of this.news.splice(0)) {
      input.say(line)
      // nothing else proves a step with no CI job: the gate cannot be completed, and CI alone is waited for
      if (step.jobs.length === 0) this.abandon()
    }
    const due = this.gate.filter((step) => !this.started.has(step) && this.isDue(step, input.after))
    if (!this.closed && due.length > 0) await this.begin(due, input)
    const onHost = (step: GateStep) => this.started.get(step)?.outcome === 'green'
    return this.gate.every((step) => onHost(step) || this.greenInCi(step)) && this.gate.some(onHost)
  }

  async stop(): Promise<void> {
    this.stopping = true
    const runs = [...this.started.values()]
    for (const run of runs) run.proc.kill('SIGTERM')
    const timer = setTimeout(() => {
      for (const run of runs) run.proc.kill('SIGKILL')
    }, KILL_AFTER_MS)
    await Promise.allSettled(runs.map((run) => run.ended))
    clearTimeout(timer)
    const made = this.host
    this.host = undefined
    if (made)
      await Bun.spawn(['git', '-C', made.root, 'worktree', 'remove', '--force', made.path], {
        stdout: 'ignore',
        stderr: 'ignore',
      }).exited
  }

  private read(checks: readonly JobCheck[] | undefined, open: boolean): void {
    const now = Date.now()
    if (this.polledAt !== undefined)
      for (const job of this.queued) this.waitedMs.set(job, (this.waitedMs.get(job) ?? 0) + now - this.polledAt)
    this.polledAt = now
    if (checks !== undefined) {
      const waiting = checks.filter((check) => check.bucket === 'pending' && check.state === 'QUEUED')
      this.queued = new Set(waiting.map((check) => check.name))
      if (waiting.length > 0) this.queued.add(undefined)
      const red = new Set(checks.filter((check) => check.bucket !== 'pass').map((check) => check.name))
      this.green = new Set(checks.map((check) => check.name).filter((name) => !red.has(name)))
    }
    if (!open) this.queued = new Set()
  }

  private greenInCi({ jobs }: GateStep): boolean {
    return jobs.length > 0 && jobs.every((job) => this.green.has(job))
  }

  private isDue(step: GateStep, after: number): boolean {
    const jobs = step.jobs.length > 0 ? step.jobs : [undefined]
    return !this.greenInCi(step) && jobs.some((job) => this.queued.has(job) && (this.waitedMs.get(job) ?? 0) >= after)
  }

  private drop(run: Started): void {
    run.outcome = 'dropped'
    run.proc.kill('SIGTERM')
  }

  private abandon(): void {
    this.closed = true
    for (const run of this.started.values()) if (run.outcome === 'running') this.drop(run)
  }

  private async begin(
    due: readonly GateStep[],
    { host, say }: { host: () => Promise<ProofHost | null>; say: (line: string) => void },
  ): Promise<void> {
    if (!this.host) {
      const made = await this.prepare(await host(), say)
      if (!made) {
        this.closed = true
        return
      }
      this.host = made
    }
    say(
      `ci: a job of the run on ${this.host.head.slice(0, 8)} still waits for a runner: ${due.length} of ${this.gate.length} steps of checks.offMini start on the step hosts beside it (${due.map(labelOf).join(', ')})`,
    )
    for (const step of due) this.spawn(step, this.host)
  }

  private async prepare(
    host: ProofHost | null,
    say: (line: string) => void,
  ): Promise<(ProofHost & { path: string }) | undefined> {
    if (!host) return undefined
    const path = join(host.main, '.claude', 'worktrees', host.name)
    const git = async (...args: string[]) => {
      const proc = Bun.spawn(['git', '-C', host.root, ...args], {
        env: { ...host.env },
        stdout: 'ignore',
        stderr: 'pipe',
      })
      const said = await new Response(proc.stderr).text()
      return (await proc.exited) === 0 ? undefined : said.trim()
    }
    // one a killed land left behind
    await git('worktree', 'remove', '--force', path)
    const failed = await git('worktree', 'add', '--quiet', '--detach', path, host.head)
    if (failed === undefined) return { ...host, path }
    say(`ci: no proof on the step hosts, waiting for CI: no worktree for it: ${failed.split('\n').at(-1)}`)
    return undefined
  }

  private spawn(step: GateStep, host: ProofHost & { path: string }): void {
    const env = { ...host.env }
    // the lead's own slot settings keep a step at home or pin it: the gate takes any host
    for (const name of ['FACTORY_SLOT_ACTIVE', 'FACTORY_SLOT_HOST', 'FACTORY_SLOT_REMOTE', 'FACTORY_SLOT_OPEN'])
      delete env[name]
    const argv = ['factory', 'slot', 'run', '--off-mini', '--name', `${host.project} ${step.step}`]
    const proc = Bun.spawn([...argv, '--', 'make', step.make, ...step.vars], {
      cwd: host.path,
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const run: Started = { proc, outcome: 'running', ended: Promise.resolve() }
    this.started.set(step, run)
    const lines: string[] = []
    const read = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      const decoder = new TextDecoder()
      let pending = ''
      for await (const chunk of stream) {
        const parts = (pending + decoder.decode(chunk, { stream: true })).split('\n')
        pending = parts.pop() ?? ''
        lines.push(...parts)
        lines.splice(0, Math.max(0, lines.length - TAIL_LINES))
      }
      if (pending !== '') lines.push(pending)
    }
    const output = Promise.all([read(proc.stdout), read(proc.stderr)]).catch(() => undefined)
    run.ended = (async () => {
      const code = await proc.exited
      // a process that outlives the step and holds its pipe open must not hold the verdict back
      await Promise.race([output, Bun.sleep(2000)])
      if (run.outcome !== 'running' || this.stopping) return
      run.outcome = code === 0 ? 'green' : 'failed'
      const left = step.jobs.length > 0 ? `left to CI (${step.jobs.join(', ')})` : 'left to CI'
      if (code === MAKE_FAILED)
        this.news.push({
          step,
          line: `ci: step ${labelOf(step)} is red on ${host.head.slice(0, 8)} on the step hosts (exit ${code}), ${left}:\n${lines.slice(-TAIL_LINES).join('\n')}`,
        })
      else if (code !== 0)
        this.news.push({
          step,
          line: `ci: no proof on the step hosts, waiting for CI: ${labelOf(step)} was not judged (exit ${code}): ${lines.at(-1) ?? 'no output'}`,
        })
      host.settled()
    })()
  }
}
