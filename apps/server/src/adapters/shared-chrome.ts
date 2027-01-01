/**
 * One browser context of this machine's shared headless Chrome (dotfiles `rules/browser.md`), driven by `playwright-cli`:
 * what a mark's crop and a picture of the Console both do around their own steps.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { err, portError, type PortError, type Result } from '../kernel/result.ts'
import { EXIT_TIMEOUT, type ProcessOutcome, type runProcess } from './process.ts'

/** `shared-chrome ensure` itself waits up to 90 s for a Chrome to start. */
const ENSURE_MS = 100_000
export const STEP_MS = 30_000

/** What the CLI said went wrong: the line after its `### Error` heading, else its first. */
function reasonOf(done: ProcessOutcome): string {
  if (done.exitCode === EXIT_TIMEOUT) return 'timed out'
  const lines = `${done.stdout}\n${done.stderr}`
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines[lines.indexOf('### Error') + 1] ?? `exit ${done.exitCode}`).slice(0, 200)
}

export const stepFailed = (step: string, done: ProcessOutcome) =>
  err(portError('unreadable', `${step}: ${reasonOf(done)}`))

export interface ChromeSession {
  /** one command of the session */
  browser: (args: string[], timeoutMs?: number) => Promise<ProcessOutcome>
  /** a folder of the session's own, gone after it */
  scratch: string
}

/** Attaches a session to the shared Chrome, hands it to `use`, and detaches and clears up whatever `use` did. */
export async function inSharedChrome<T>(
  options: { run: typeof runProcess; work: string; session: string; idleMs: number },
  use: (chrome: ChromeSession) => Promise<Result<T, PortError>>,
): Promise<Result<T, PortError>> {
  const { run, work, session, idleMs } = options
  let scratch: string | null = null
  try {
    await mkdir(work, { recursive: true })
    const cwd = (scratch = await mkdtemp(join(work, `${session}-`)))
    const call = (cmd: string[], timeoutMs: number) => run(cmd, timeoutMs, { cwd, stderr: 'capture' })
    const browser: ChromeSession['browser'] = (args, timeoutMs = STEP_MS) =>
      call(['playwright-cli', `-s=${session}`, ...args], timeoutMs)

    const chrome = await call(['shared-chrome', 'ensure'], ENSURE_MS)
    if (chrome.exitCode !== 0) return stepFailed('shared-chrome ensure', chrome)
    try {
      const attached = await browser(['attach', `--cdp=${chrome.stdout.trim()}`, `--idle-timeout=${idleMs}`])
      if (attached.exitCode !== 0) return stepFailed('attach', attached)
      return await use({ browser, scratch: cwd })
    } finally {
      await browser(['detach'])
    }
  } catch (error) {
    return err(portError('unreadable', (error instanceof Error ? error.message : String(error)).slice(0, 200)))
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
  }
}
