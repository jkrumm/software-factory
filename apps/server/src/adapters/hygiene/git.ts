import { PassStopped, passStop } from '../../kernel/pass-stop.ts'
import { type PortError } from '../../kernel/result.ts'
import { EXIT_STOPPED, GitTimeout, gitIn, type ProcessResult, runProcess, STOP_CHILD_GRACE_MS } from '../process.ts'

/** The commands the sweep runs; the defaults are the PATH's, the tests put fakes here. */
export interface Tools {
  git: string
  make: string
  bun: string
  /** the dead-code analyzer (`deadcode` probe); absent from the PATH the probe is `failed`: a check that did not run */
  fallow: string
  /** the advisory scanner for Cargo, Python and Swift lockfiles (`advisories` probe); absent from the PATH those lockfiles are a part that did not run */
  osv: string
  /** GitHub's CLI, for facts about the repo on GitHub (`ci`, `deps`) */
  gh: string
  /** the command a scripted fix puts before its check, so the check runs in one of the host's test slots (`factory slot run`); empty: no slot, the fix is not run */
  slot: string[]
  /** makes a checkout outside `repo`'s directory count as its tree for a step until the returned call (`kernel/lent-trees.ts`) */
  lend: (tree: string, repo: string) => () => void
  /** the command that takes a project's merge window around what follows `--project <name> --` (`factory merge-lock`); empty: no fix lands a pull request */
  mergeLock: string[]
  /** `factory plan tidy`: moves the closed rows of the checkout's plan folder to `done/`, staged */
  tidy: string[]
  /** `factory plan check`: what the moved plan folder passes before it is committed */
  planCheck: string[]
}

/** The tools of the sweep by their PATH names; `HygieneCheckerOptions` and the tests replace single ones. */
export const defaultTools = (git = 'git'): Tools => ({
  git,
  make: 'make',
  bun: 'bun',
  fallow: 'fallow',
  osv: 'osv-scanner',
  gh: 'gh',
  slot: ['factory', 'slot', 'run', '--name', 'hygiene-fix', '--'],
  lend: () => () => {},
  mergeLock: ['factory', 'merge-lock'],
  tidy: ['factory', 'plan', 'tidy'],
  planCheck: ['factory', 'plan', 'check'],
})

const GIT_TIMEOUT_MS = 60_000

/** git's own words (under `LC_ALL=C`) for a push the branch moved under: the next pass reads the new tip. */
export const BEHIND = /! \[rejected\].*\((?:non-fast-forward|fetch first)\)/

/** A command that ran and did not succeed, or did not finish; `kind` is what the port reports. */
export class ProcessFailed extends Error {
  constructor(
    message: string,
    readonly kind: PortError['kind'] = 'gone',
  ) {
    super(message)
  }
}

/** A child the stop ended (or never started) answers nothing: no caller may read it as the command's own verdict. */
const unlessCut = <T extends ProcessResult>(result: T): T => {
  if (result.exitCode === EXIT_STOPPED) throw new PassStopped()
  return result
}

/**
 * Runs `cmd` in `cwd` under the server's secret-free environment; the process cannot start -> `CannotExecute`. Inside a
 * loop pass the server's stop ends it with everything it started (SIGTERM, which `factory slot run` passes to the group its
 * command leads, then SIGKILL), and the call throws `PassStopped`.
 */
export async function exec(
  cmd: string[],
  timeoutMs: number,
  cwd?: string,
  env?: Record<string, string>,
): Promise<ProcessResult> {
  const signal = passStop()
  const stop = signal ? { signal, group: true, stopGraceMs: STOP_CHILD_GRACE_MS } : {}
  return unlessCut(await runProcess(cmd, timeoutMs, { cwd, ...(env ? { env } : {}), ...stop }))
}

export { withStderr } from '../process.ts'

/** The stdout of `git <args>` in `cwd`; a non-zero exit or a timeout is a `ProcessFailed`. */
export async function gitOut(tools: Tools, cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<string> {
  const what = `git ${args[0] ?? ''}`
  const signal = passStop()
  const result = await gitIn(cwd, ['-c', 'core.quotePath=false', ...args], {
    git: tools.git,
    timeoutMs,
    ...(signal ? { signal } : {}),
  })
    .then(unlessCut)
    .catch((error: unknown) => {
      if (!(error instanceof GitTimeout)) throw error
      throw new ProcessFailed(`${what} did not finish in ${Math.round(timeoutMs / 1000)} s`, 'timeout')
    })
  if (result.exitCode !== 0) throw new ProcessFailed(`${what} failed (exit ${result.exitCode})`)
  return result.stdout
}

/** The stdout of `git <args>`, or undefined when it did not succeed. */
export async function gitTry(tools: Tools, cwd: string, args: string[]): Promise<string | undefined> {
  return gitOut(tools, cwd, args).then(
    (out) => out,
    (error: unknown) => {
      // the stop is no answer of git's
      if (error instanceof PassStopped) throw error
      return undefined
    },
  )
}
