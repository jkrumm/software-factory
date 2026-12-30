import { accessSync, constants } from 'node:fs'
import { resolve } from 'node:path'
import type { RelayEvent } from '@software-factory/contract'
import { type Judged, tracePort } from '../kernel/telemetry.ts'
import { withoutSecrets } from './secret-env.ts'

/** Stands in for an exit code when the process had to be killed for taking too long. */
export const EXIT_TIMEOUT = -1
/** Stands in for an exit code when the caller's signal stopped the process. */
export const EXIT_STOPPED = -2

/** Longest one `hc` or `git` invocation may run before it is killed, unless the caller says more. */
export const DEFAULT_PROCESS_TIMEOUT_MS = 10_000
/** How long a child gets to end by itself at its caller's stop before the kill: well inside the passes' 10 s grace. */
export const STOP_CHILD_GRACE_MS = 3_000

export interface ProcessResult {
  exitCode: number
  stdout: string
}

/** What `runProcess` knows beyond the exit code and stdout. */
export interface ProcessOutcome extends ProcessResult {
  /** what the program wrote on stderr; empty unless the call asked for it (`stderr: 'capture'`) */
  stderr: string
  /** the time limit (or the caller's signal) killed it; the exit code is then `EXIT_TIMEOUT` or `EXIT_STOPPED` and the output is empty */
  timedOut: boolean
  /** the CPU time the program used (user and system), µs; absent when it was killed or the runtime did not say */
  cpuUs?: number
}

/** The command could not be started at all (no such binary): retrying will not help. */
export class CannotExecute extends Error {
  constructor(
    readonly command: string,
    cause: unknown,
  ) {
    super(`cannot execute ${command}: ${String(cause)}`)
    this.name = 'CannotExecute'
  }
}

export interface RunOptions {
  /** the child's whole environment; default `childEnv()` */
  env?: Record<string, string>
  cwd?: string
  /** written to its stdin, which is then closed; absent: stdin is closed at once */
  input?: string
  /** gives it a process group of its own, so a kill reaches what it started (`make` and its recipes, the `ssh` under `git fetch`) */
  group?: boolean
  /** kills it early; the exit code is then `EXIT_STOPPED` */
  signal?: AbortSignal
  /**
   * The signal's stop sends SIGTERM first and kills after this long: for a program that starts a process group of its own
   * (`factory slot run`), which only it can end. A time limit still kills at once.
   */
  stopGraceMs?: number
  /** `ignore` (default) drops stderr; `capture` returns it in `stderr` */
  stderr?: 'ignore' | 'capture'
  /** a timed-out call the caller expects (an offline host): its `port.failed` record is a warning, not an error; the call still counts as failed */
  expectedFailure?: boolean
}

export type Run = (cmd: string[], timeoutMs: number, options?: RunOptions) => Promise<ProcessResult>

/** `cmd` with stderr folded into stdout, which `runProcess` alone drops. */
export const withStderr = (cmd: string[]): string[] => ['/bin/sh', '-c', 'exec "$@" 2>&1', 'sh', ...cmd]

/** The server's own secrets stay out of every child it starts (`adapters/secret-env.ts`); `extra` is named by the caller. */
export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(withoutSecrets(extra)).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
}

/** Kills a program that leads its own process group and everything it started; a program that does not, on its own. */
export function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone: what was wanted
    }
  }
}

/** Asks it to end (the group, where it leads one) and waits for it, at most `graceMs`. */
async function terminate(
  proc: { pid: number; exited: Promise<number> },
  group: boolean,
  graceMs: number,
): Promise<void> {
  try {
    process.kill(group ? -proc.pid : proc.pid, 'SIGTERM')
  } catch {
    return
  }
  let timer: Timer | undefined
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, graceMs)
  })
  await Promise.race([proc.exited, late])
  clearTimeout(timer)
}

/** The process groups running now: every way out of this process takes them along. */
const groups = new Set<number>()

process.on('exit', () => {
  for (const pid of groups) killGroup(pid)
})

/**
 * Runs a command and reads its stdout; past `timeoutMs` it is killed and the exit code is `EXIT_TIMEOUT`. The timeout is
 * a helper's hang guard (git, sysctl, `hc`), never a budget for an agent (`rules/agent-limits.md`); every call has one.
 * A start that fails throws `CannotExecute`. A grandchild that still holds the pipes does not keep the call waiting: after
 * a kill the call returns at once.
 */
export const runProcess = (
  cmd: readonly string[],
  timeoutMs: number,
  options: RunOptions = {},
): Promise<ProcessOutcome> =>
  tracePort(
    {
      name: `process.${programOf(cmd)}`,
      port: 'process',
      attrs: { program: programOf(cmd), verb: verbOf(cmd) },
      failureLevel: options.expectedFailure ? 'warn' : 'error',
    },
    () => spawnProcess(cmd, timeoutMs, options),
    judgeOutcome,
  )

/** The program's file name, which is all a span says of the command: never its arguments. */
const programOf = (cmd: readonly string[]): string => {
  const name = (cmd[0] ?? '').split('/').pop() ?? ''
  return /^[A-Za-z0-9._-]{1,32}$/.test(name) ? name : 'other'
}

/** The first word after the program's flags when it is a plain lowercase verb (`git status`, `hc run`); a path, a message or a shell script is not one. */
const verbOf = (cmd: readonly string[]): string | null => {
  if (programOf(cmd) === 'sh') return null
  const args = cmd.slice(1)
  const at = args[0] === '-C' ? 2 : 0
  const verb = args[at]
  return verb !== undefined && /^[a-z][a-z-]{0,23}$/.test(verb) ? verb : null
}

/** A kill by the time limit is a failed call; a caller's own stop and a non-zero exit (`git diff --quiet`) are answers, not failures. */
const judgeOutcome = (outcome: ProcessOutcome): Judged => {
  if (outcome.timedOut) {
    return outcome.exitCode === EXIT_TIMEOUT
      ? { result: 'timeout', failed: true }
      : { result: 'stopped', failed: false }
  }
  return outcome.exitCode === 0
    ? { result: 'ok', failed: false }
    : { result: 'exit', failed: false, attrs: { 'exit.code': outcome.exitCode } }
}

/** A path that names no executable file fails to start on every host: checked here, not left to the runtime, which throws on one host and answers exit 127 on another. */
const checkStartable = (program: string, cwd: string | undefined): void => {
  if (!program.includes('/')) return
  try {
    accessSync(resolve(cwd ?? process.cwd(), program), constants.X_OK)
  } catch (cause) {
    throw new CannotExecute(program, cause)
  }
}

const spawnProcess = async (
  cmd: readonly string[],
  timeoutMs: number,
  options: RunOptions,
): Promise<ProcessOutcome> => {
  const capture = options.stderr === 'capture'
  const stopped = (timedOut: boolean): ProcessOutcome => ({
    exitCode: timedOut ? EXIT_TIMEOUT : EXIT_STOPPED,
    stdout: '',
    stderr: '',
    timedOut: true,
  })
  if (options.signal?.aborted) return stopped(false)
  checkStartable(cmd[0] ?? '', options.cwd)
  let proc: Bun.Subprocess<Bun.SpawnOptions.Writable, 'pipe', 'pipe' | 'ignore'>
  try {
    proc = Bun.spawn([...cmd], {
      stdin: options.input === undefined ? 'ignore' : Buffer.from(options.input),
      stdout: 'pipe',
      stderr: capture ? 'pipe' : 'ignore',
      env: options.env ?? childEnv(),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      detached: options.group === true,
    }) as typeof proc
  } catch (cause) {
    throw new CannotExecute(cmd[0] ?? '', cause)
  }
  let timer: Timer | undefined
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  const text = (stream: unknown): Promise<string> =>
    stream ? new Response(stream as ReadableStream<Uint8Array>).text() : Promise.resolve('')
  const finished = Promise.all([text(proc.stdout), text(proc.stderr), proc.exited]).then(
    ([stdout, stderr, exitCode]): ProcessOutcome => {
      const cpu = proc.resourceUsage()?.cpuTime.total
      return { exitCode, stdout, stderr, timedOut: false, ...(cpu === undefined ? {} : { cpuUs: Number(cpu) }) }
    },
  )
  finished.catch(() => {})
  let onAbort = () => {}
  const aborted = new Promise<'stopped'>((resolve) => {
    onAbort = () => resolve('stopped')
    options.signal?.addEventListener('abort', onAbort, { once: true })
  })
  if (options.group) groups.add(proc.pid)
  try {
    const outcome = await Promise.race([finished, deadline, aborted])
    if (outcome !== 'timeout' && outcome !== 'stopped') return outcome
    if (outcome === 'stopped' && options.stopGraceMs !== undefined) {
      await terminate(proc, options.group === true, options.stopGraceMs)
    }
    if (options.group) killGroup(proc.pid)
    else proc.kill('SIGKILL')
    return stopped(outcome === 'timeout')
  } finally {
    clearTimeout(timer)
    groups.delete(proc.pid)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

/** `timeout`'s own exit code */
const STREAM_TIMED_OUT_EXIT = 124

/**
 * Starts a command and hands on what it writes as it writes it: one `RelayEvent` line per chunk and last its exit code.
 * Past `timeoutMs`, and when the reader goes away, it and its process group are killed. Throws `CannotExecute`.
 */
export function streamProcess(
  cmd: readonly string[],
  timeoutMs: number,
  options: { env: Record<string, string>; cwd: string; input?: string },
): ReadableStream<Uint8Array> {
  checkStartable(cmd[0] ?? '', options.cwd)
  let proc: Bun.Subprocess<Bun.SpawnOptions.Writable, 'pipe', 'pipe'>
  try {
    proc = Bun.spawn([...cmd], {
      stdin: options.input === undefined ? 'ignore' : Buffer.from(options.input),
      stdout: 'pipe',
      stderr: 'pipe',
      env: options.env,
      cwd: options.cwd,
      detached: true,
    }) as typeof proc
  } catch (cause) {
    throw new CannotExecute(cmd[0] ?? '', cause)
  }
  groups.add(proc.pid)
  let late = false
  let gone = false
  const timer = setTimeout(() => {
    late = true
    killGroup(proc.pid)
  }, timeoutMs)
  const over = () => {
    clearTimeout(timer)
    groups.delete(proc.pid)
  }
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: RelayEvent) => {
        if (!gone) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      }
      const pump = async (from: ReadableStream<Uint8Array>, key: 'out' | 'err') => {
        for await (const chunk of from) {
          const data = Buffer.from(chunk).toString('base64')
          send(key === 'out' ? { out: data } : { err: data })
        }
      }
      void Promise.all([pump(proc.stdout, 'out'), pump(proc.stderr, 'err'), proc.exited]).then(
        ([, , code]) => {
          over()
          if (late) send({ err: Buffer.from('factory relay: it did not end in time\n').toString('base64') })
          send({ exit: late ? STREAM_TIMED_OUT_EXIT : code })
          if (!gone) controller.close()
        },
        (error: unknown) => {
          over()
          killGroup(proc.pid)
          if (!gone) controller.error(error)
        },
      )
    },
    cancel() {
      gone = true
      over()
      killGroup(proc.pid)
    },
  })
}

const GIT_TIMEOUT_MS = 30_000

export interface GitOptions {
  run?: Run
  git?: string
  signal?: AbortSignal
  /** the program leads a process group of its own, so a kill reaches what it started; always so with a `signal` */
  group?: boolean
  /** environment added to the secret-free one (`LC_ALL`) */
  env?: Record<string, string>
}

export class GitTimeout extends Error {}

/** Git in a repo: no prompt, the server's secrets left out, a process timeout. A timeout throws; an exit code is the caller's. */
export async function gitIn(
  repo: string,
  args: string[],
  options: GitOptions & { timeoutMs?: number } = {},
): Promise<ProcessResult & { stderr?: string }> {
  const run = options.run ?? runProcess
  const done: ProcessResult & { stderr?: string } = await run(
    [options.git ?? 'git', '-C', repo, ...args],
    options.timeoutMs ?? GIT_TIMEOUT_MS,
    {
      env: childEnv({ GIT_TERMINAL_PROMPT: '0', ...options.env }),
      stderr: 'capture',
      ...(options.group || options.signal ? { group: true } : {}),
      // asked first: git then removes its lock files and a half-made worktree itself
      ...(options.signal ? { signal: options.signal, stopGraceMs: STOP_CHILD_GRACE_MS } : {}),
    },
  )
  if (done.exitCode === EXIT_TIMEOUT) throw new GitTimeout(`git ${args[0]} did not finish in time`)
  return done
}
