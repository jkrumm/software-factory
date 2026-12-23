import { join } from 'node:path'
import { offMiniStep } from '@software-factory/contract/project'

/**
 * The full gate off the mini: `checks.offMini` of the default branch's project.yaml, run on the step hosts by `factory land`
 * for a head with a CI job that waits for a runner (docs/operations.md "Merging"). Each step is `factory slot run --off-mini`, so none ever
 * runs on the mini; they run over a worktree of their own, detached on exactly the head.
 */

/** One step of the gate as land runs it: the step's name, its make target and the `VAR=value` words. */
export interface GateStep {
  step: string
  make: string
  vars: string[]
}

export type ProofVerdict =
  | { kind: 'green' }
  | { kind: 'red'; step: string; code: number; tail: string }
  /** no step host judged the tree: CI is the only proof left */
  | { kind: 'none'; why: string }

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
    if (typeof entry !== 'string') return undefined
    const { step, vars } = offMiniStep(entry)
    const declared = doc.steps[step]
    if (!isRecord(declared) || declared.remote !== true) return undefined
    gate.push({ step, make: typeof declared.make === 'string' ? declared.make : step, vars })
  }
  return gate
}

interface Running {
  kill(signal: NodeJS.Signals): void
  exited: Promise<number>
}

/** The gate of one head: started at most once, stopped (its worktree removed) by whoever waited for it. */
export class OffMiniProof {
  verdict: ProofVerdict | undefined
  private readonly running: Running[] = []
  private worktree: { root: string; path: string } | undefined
  private stopping = false
  private ended: Promise<unknown> = Promise.resolve()

  async start(input: {
    /** the lead's worktree */
    root: string
    /** the main checkout: the proof's worktree sits under it, where the factory knows the project */
    main: string
    name: string
    head: string
    project: string
    gate: readonly GateStep[]
    env: Readonly<Record<string, string | undefined>>
    /** called once, when the verdict is in */
    settled: () => void
  }): Promise<void> {
    const path = join(input.main, '.claude', 'worktrees', input.name)
    const git = async (...args: string[]) => {
      const proc = Bun.spawn(['git', '-C', input.root, ...args], {
        env: { ...input.env },
        stdout: 'ignore',
        stderr: 'pipe',
      })
      const said = await new Response(proc.stderr).text()
      return (await proc.exited) === 0 ? undefined : said.trim()
    }
    // one a killed land left behind
    await git('worktree', 'remove', '--force', path)
    const failed = await git('worktree', 'add', '--quiet', '--detach', path, input.head)
    if (failed !== undefined) {
      this.verdict = { kind: 'none', why: `no worktree for it: ${failed.split('\n').at(-1)}` }
      return
    }
    this.worktree = { root: input.root, path }
    const env = { ...input.env }
    // the lead's own slot settings keep a step at home or pin it: the gate takes any host
    for (const name of ['FACTORY_SLOT_ACTIVE', 'FACTORY_SLOT_HOST', 'FACTORY_SLOT_REMOTE', 'FACTORY_SLOT_OPEN'])
      delete env[name]
    let green = 0
    const settle = (verdict: ProofVerdict): void => {
      if (this.verdict !== undefined || this.stopping) return
      this.verdict = verdict
      // one step that judged the tree red, or none, is the answer: the others are dropped
      if (verdict.kind !== 'green') this.kill('SIGTERM')
      input.settled()
    }
    const ends = input.gate.map(async ({ step, make, vars }) => {
      const label = [step, ...vars].join(' ')
      const argv = ['factory', 'slot', 'run', '--off-mini', '--name', `${input.project} ${step}`]
      const proc = Bun.spawn([...argv, '--', 'make', make, ...vars], {
        cwd: path,
        env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      })
      this.running.push(proc)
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
      const code = await proc.exited
      // a process that outlives the step and holds its pipe open must not hold the verdict back
      await Promise.race([output, Bun.sleep(2000)])
      if (code === 0) {
        if (++green === input.gate.length) settle({ kind: 'green' })
      } else if (code === MAKE_FAILED)
        settle({ kind: 'red', step: label, code, tail: lines.slice(-TAIL_LINES).join('\n') })
      else settle({ kind: 'none', why: `${label} was not judged (exit ${code}): ${lines.at(-1) ?? 'no output'}` })
    })
    this.ended = Promise.allSettled(ends)
  }

  private kill(signal: NodeJS.Signals): void {
    for (const proc of this.running) proc.kill(signal)
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.kill('SIGTERM')
    const timer = setTimeout(() => this.kill('SIGKILL'), KILL_AFTER_MS)
    await this.ended
    clearTimeout(timer)
    const made = this.worktree
    this.worktree = undefined
    if (made)
      await Bun.spawn(['git', '-C', made.root, 'worktree', 'remove', '--force', made.path], {
        stdout: 'ignore',
        stderr: 'ignore',
      }).exited
  }
}
