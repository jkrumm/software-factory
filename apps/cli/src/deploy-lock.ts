import { mkdirSync } from 'node:fs'
import { constants, homedir } from 'node:os'
import { join } from 'node:path'
import { send } from '@software-factory/client'
import {
  DEPLOY_LOCK_HOME_DIR,
  FIX_SHIFT_MS,
  MERGE_LOCK_SUFFIX,
  MERGE_QUEUE_SUFFIX,
  whenWords,
} from '@software-factory/contract'
import { credentialOf } from './credentials.ts'
import { endpointOf } from './endpoint.ts'
import { announceHolder, watchHolder } from './deploy-holder.ts'
import { usage } from './exit.ts'
import { type Io } from './operation.ts'
import { callerCwd } from './caller-cwd.ts'
import { EX_TEMPFAIL, exitCodeOf, signalGroup } from './slot.ts'
import { type Line, lineOf } from './merge-heads.ts'
import { enterLine, leaveLine, lockPid, reason, releaseLock, tryTake, waitersAhead } from './pid-lock.ts'

const USAGE = 'usage: deploy-lock --project <name> -- <cmd> [args…]'
const MERGE_USAGE = 'usage: merge-lock --project <name> -- <cmd> [args…]'
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** How long a caller waits for a live holder (`FACTORY_DEPLOY_LOCK_WAIT_MS`). */
const DEFAULT_WAIT_MS = 30 * 60_000
/** A merge lock is held across a CI run (~17 min), so a queue of leads waits longer (`FACTORY_MERGE_LOCK_WAIT_MS`). */
const DEFAULT_MERGE_WAIT_MS = 90 * 60_000

/**
 * The locks of a project, each its own file: the deploy, the merge window (rebase, push, CI, merge) and the push of a
 * range of plan files, which takes no window. The last one's name does not end in `.lock`, which the server reads as a
 * deploy lock.
 */
export type LockKind = 'deploy' | 'merge' | 'plans'
const LOCK_SUFFIXES: Record<LockKind, string> = { deploy: '.lock', merge: MERGE_LOCK_SUFFIX, plans: '.plans.push' }
/** How often a waiter looks again (`FACTORY_DEPLOY_LOCK_POLL_MS`). */
const DEFAULT_POLL_MS = 2_000

const number = (value: string | undefined, fallback: number): number => {
  const n = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 0 ? n : fallback
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * `factory deploy-lock --project <name> -- <cmd> [args…]`: runs the command, with this process's own stdin, stdout and
 * stderr, while holding the one deploy lock of the project on this host, so two leads of one project never deploy at the
 * same time. The exit code is the command's. A live holder is waited for (`FACTORY_DEPLOY_LOCK_WAIT_MS`, 30 min, polled
 * every `FACTORY_DEPLOY_LOCK_POLL_MS`, 2 s); past that, and whenever the lock cannot be created or read, it is one stderr
 * line and exit 75 without running the command. **Closed always:** there is no server call and no open-on-outage mode.
 * While it waits it names the holder, and it exits 0 without running when the holder's deploy already holds its commit
 * (`deploy-holder.ts`).
 * The lock is a symlink to the holder's pid and start time in `FACTORY_DEPLOY_LOCK_DIR` (default `~/.local/state/factory/deploy-locks`).
 * `kind: 'merge'` (`factory merge-lock`) is the same lock under `<project>.merge.lock`: the one merge window of a project,
 * so leads rebase, wait for CI and merge one at a time instead of rebasing against each other's merges forever. It waits
 * up to `FACTORY_MERGE_LOCK_WAIT_MS` (90 min) from the last time the line ahead moved, and is a queue: each waiter leaves a
 * entry in `<project>.merge.queue` naming when it asked, and only the oldest live entry takes the lock, so nobody
 * overtakes, but a batch of lands in one line may pass the older entries that are not in it, once (NL89); one that waited says when it got the window. What the caller read before the wait may be stale by then, so
 * the command reads the head itself. A lock names its holder by pid and start time, so a pid the system gave to another process is a dead holder.
 * A finished merge-lock call is also reported to the server (`POST /merge-windows`:
 * when it asked, when it got the window, when it gave it back), after the command and the release, best effort: a server
 * that cannot be reached changes neither the lock nor the exit code.
 */
async function deployLock(input: { project: string; command: string[]; kind?: LockKind }, io: Io): Promise<number> {
  const [program, ...args] = input.command
  const kind = input.kind ?? 'deploy'
  if (!program || !NAME.test(input.project)) throw usage(kind === 'merge' ? MERGE_USAGE : USAGE)
  const at = { dir: lockDirOf(io.env), project: input.project }
  const waiting =
    kind === 'deploy' ? { whileWaiting: watchHolder(at, join(at.dir, `${input.project}.lock`), input.command, io) } : {}
  return withLock({ project: input.project, kind, ...waiting }, io, async (held) => {
    const announced = kind === 'deploy' ? announceHolder(at, input.command, io) : undefined
    let child: ReturnType<typeof Bun.spawn>
    try {
      child = Bun.spawn([program, ...args], {
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
        env: announced?.env ?? io.env,
        detached: true,
      })
    } catch (error) {
      announced?.clear()
      io.err(`factory: cannot run ${program}: ${reason(error)}\n`)
      return 127
    }
    held.track(child)
    await child.exited
    held.track(undefined)
    announced?.clear()
    return exitCodeOf(child)
  })
}

/** What a merge window's report says besides its times: what refused it, the head it was for and how the call was made. */
export interface WindowFacts {
  step: string | null
  head: string | null
  allowRed: boolean
  noCi: boolean
  enteredGreen: boolean
  /**
   * `skipped-disjoint`: merged without CI on the head; `proven-tree`: its own run on top of the lands ahead proved its
   * tree; `batch-tree`: the run of the top of its batch did, so it had none (NL89); `step-hosts`: its tree passed the
   * project's `checks.offMini` steps while CI queued
   */
  ci?: 'skipped-disjoint' | 'proven-tree' | 'batch-tree' | 'step-hosts'
}

/** What a body run under a lock sees: the signal that asked it to stop, and the child that signal is passed on to. */
export interface Held {
  stopped(): NodeJS.Signals | undefined
  /** the child a SIGINT, SIGTERM or SIGHUP is passed on to (its process group: spawn it `detached`); undefined: none */
  track(child: { pid: number; kill: (signal: NodeJS.Signals) => void } | undefined): void
  /** the merge line this call stands in; a deploy lock has none */
  line?: Line
}

/**
 * Runs `body` while holding the project's lock of `kind` on this host, waiting for a live holder as `deploy-lock` and
 * `merge-lock` do (exit 75 past the wait or on an unreadable lock, without running the body), and returns its exit code.
 * A merge window is reported to the server afterwards, best effort, as `merge-lock` reports it. `whileWaiting` runs on every
 * poll while a live holder is waited for; a number it returns ends the wait with that exit code, the body never run. `facts`
 * is read once the call ended and goes into the report; a call that failed without ever holding the window and names no step
 * was refused at `lock`.
 */
export async function withLock(
  input: {
    project: string
    kind: LockKind
    whileWaiting?: (line?: Line) => Promise<number | undefined>
    facts?: () => WindowFacts
    /** the landing that fixes a red default branch: first in line behind the holder */
    first?: boolean
  },
  io: Io,
  body: (held: Held) => Promise<number>,
): Promise<number> {
  if (!NAME.test(input.project)) throw usage(input.kind === 'merge' ? MERGE_USAGE : USAGE)
  const timing: Timing = {}
  const code = await holdAndRun(input, io, timing, body)
  if ((input.kind ?? 'deploy') === 'merge' && timing.requestedAt) {
    const facts = input.facts?.()
    await reportWindow(io, {
      project: input.project,
      requestedAt: timing.requestedAt,
      acquiredAt: timing.acquiredAt ?? null,
      releasedAt: new Date(),
      exitCode: code,
      ...(facts ? { ...facts, step: facts.step ?? (!timing.acquiredAt && code !== 0 ? 'lock' : null) } : {}),
    })
  }
  return code
}

/** Where the locks, the merge line and what its lands tell each other are kept. */
export function lockDirOf(env: Record<string, string | undefined>): string {
  return env.FACTORY_DEPLOY_LOCK_DIR || join(env.HOME || homedir(), DEPLOY_LOCK_HOME_DIR)
}

/** When a call asked for its lock and when it got it, filled in as it goes. */
interface Timing {
  requestedAt?: Date
  acquiredAt?: Date
}

/** The finished merge-lock call, appended to the server's ledger. Best effort: a failure changes nothing. */
async function reportWindow(
  io: Io,
  window: {
    project: string
    requestedAt: Date
    acquiredAt: Date | null
    releasedAt: Date
    exitCode: number
  } & Partial<WindowFacts>,
): Promise<void> {
  try {
    const endpoint = endpointOf(io.env)
    const { token } = await credentialOf(io.env)
    if (!token && !endpoint.unix) return
    const cwd = callerCwd()
    await send({
      ...endpoint,
      method: 'POST',
      path: '/merge-windows',
      token,
      timeoutMs: 5_000,
      body: {
        project: window.project,
        ...(cwd === undefined ? {} : { cwd }),
        requestedAt: window.requestedAt.toISOString(),
        acquiredAt: window.acquiredAt?.toISOString() ?? null,
        releasedAt: window.releasedAt.toISOString(),
        exitCode: window.exitCode,
        ...(window.step === undefined
          ? {}
          : {
              step: window.step,
              head: window.head,
              allowRed: window.allowRed,
              noCi: window.noCi,
              enteredGreen: window.enteredGreen,
              ...(window.ci ? { ci: window.ci } : {}),
            }),
      },
    })
  } catch {
    // the ledger is a convenience
  }
}

async function holdAndRun(
  input: {
    project: string
    kind: LockKind
    whileWaiting?: (line?: Line) => Promise<number | undefined>
    first?: boolean
  },
  io: Io,
  timing: Timing,
  body: (held: Held) => Promise<number>,
): Promise<number> {
  const kind = input.kind

  const dir = lockDirOf(io.env)
  const waitMs =
    kind === 'merge'
      ? number(io.env.FACTORY_MERGE_LOCK_WAIT_MS, DEFAULT_MERGE_WAIT_MS)
      : number(io.env.FACTORY_DEPLOY_LOCK_WAIT_MS, DEFAULT_WAIT_MS)
  const pollMs = number(io.env.FACTORY_DEPLOY_LOCK_POLL_MS, DEFAULT_POLL_MS)
  const lock = join(dir, `${input.project}${LOCK_SUFFIXES[kind]}`)

  let child: { pid: number; kill: (signal: NodeJS.Signals) => void } | undefined
  let stopped: NodeJS.Signals | undefined
  const onSignal = (signal: NodeJS.Signals) => {
    stopped = signal
    if (child) signalGroup(child, signal)
  }
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.on(signal, onSignal)

  const refuse = (why: string): number => {
    io.err(`factory: ${kind} lock for ${input.project}: ${why}; not running\n`)
    return EX_TEMPFAIL
  }
  // The merge window is a line: a waiter's entry names when it asked, and only the oldest live entry may take the lock (a batch's members may pass the older entries that are not in it, once: lineOf).
  const line = kind === 'merge' ? join(dir, `${input.project}${MERGE_QUEUE_SUFFIX}`) : undefined
  let entry: string | undefined
  let view: Line | undefined
  let held = false
  try {
    try {
      mkdirSync(dir, { recursive: true })
    } catch (error) {
      return refuse(`cannot create ${dir}: ${reason(error)}`)
    }
    timing.requestedAt = new Date()
    if (line) {
      const entered = enterLine(line, timing.requestedAt.getTime() - (input.first ? FIX_SHIFT_MS : 0))
      if ('failed' in entered) return refuse(entered.failed)
      entry = entered.entry
      view = lineOf({ queue: line, heads: join(dir, `${input.project}.merge.heads`), entry })
      // only a land publishes a head: any other waiter (a release through `merge-lock`) says it is out, so lands stack over it
      if (!input.whileWaiting) view.publish('out')
    }
    // The wait counts from the last time the line ahead moved: an entry ahead gone, or another holder in the window.
    let movedAt = Date.now()
    let progress = ''
    let place = 0
    for (;;) {
      let holder = ''
      let heldBy: number | undefined
      let ahead: string[] = []
      if (line && entry) {
        const waiting = waitersAhead(line, entry)
        if ('failed' in waiting) return refuse(waiting.failed)
        ahead = waiting.ahead
      }
      // the entries older than this one, for the line's view; `ahead` is whom it waits for, which a batch reorders
      const older = ahead
      if (view) ahead = view.order(ahead)
      if (ahead.length === 0) {
        const outcome = tryTake(lock)
        if (outcome === 'taken') {
          held = true
          timing.acquiredAt = new Date()
          // `place N in line` alone reads as holding the window; a head read before this line may no longer be master's.
          if (place !== 0) {
            const waited = Math.round((timing.acquiredAt.getTime() - (timing.requestedAt?.getTime() ?? 0)) / 1000)
            io.err(
              `factory: ${kind} lock for ${input.project}: got the window at ${whenWords(timing.acquiredAt)} after ${waited}s in line\n`,
            )
          }
          break
        }
        if (outcome === 'retry') {
          if (stopped) return 128 + (constants.signals[stopped] ?? 1)
          continue
        }
        if ('failed' in outcome) return refuse(outcome.failed)
        holder = outcome.holder
        heldBy = outcome.held
      }
      if (stopped) return 128 + (constants.signals[stopped] ?? 1)
      const now = line ? `${ahead.join(',')}|${holder}` : ''
      if (now !== progress) {
        progress = now
        movedAt = Date.now()
      }
      if (line && ahead.length + 1 !== place) {
        place = ahead.length + 1
        io.err(
          `factory: ${kind} lock for ${input.project}: place ${place} in line${heldBy === undefined ? '' : `, the window is held by pid ${heldBy}`}\n`,
        )
      }
      if (Date.now() - movedAt >= waitMs) {
        const by = heldBy === undefined ? `still ${ahead.length} in line ahead` : `still held by pid ${heldBy}`
        io.err(
          `factory: ${kind} lock for ${input.project} ${by} after ${Math.round(waitMs / 1000)}s without moving; not running\n`,
        )
        return EX_TEMPFAIL
      }
      if (view) {
        view.ahead = older
        const holding = lockPid(lock)
        view.held = holding !== undefined && older.some((other) => holding === Number(other.split('-')[1]))
      }
      const ended = await input.whileWaiting?.(view)
      if (ended !== undefined) return ended
      await sleep(pollMs)
    }
    if (stopped) return 128 + (constants.signals[stopped] ?? 1)
    return await body({
      stopped: () => stopped,
      track: (next) => {
        child = next
      },
      ...(view ? { line: view } : {}),
    })
  } finally {
    for (const signal of signals) process.off(signal, onSignal)
    if (held) releaseLock(lock)
    if (line && entry) leaveLine(line, entry)
    view?.publish(undefined)
  }
}

/** `deploy-lock` / `merge-lock --project <name> -- <cmd> [args…]`: the words after the verb, split at the first `--`. */
export async function deployLockVerb(words: readonly string[], io: Io, kind: LockKind = 'deploy'): Promise<number> {
  return deployLock(lockArgs(words, kind), io)
}

/** The project and command of a lock verb, from the words after it; an unknown flag is a usage error. */
export function lockArgs(words: readonly string[], kind: LockKind) {
  const verb = kind === 'merge' ? 'merge-lock' : 'deploy-lock'
  const help = kind === 'merge' ? MERGE_USAGE : USAGE
  const split = words.indexOf('--')
  const options = split === -1 ? words : words.slice(0, split)
  const command = split === -1 ? [] : words.slice(split + 1)
  let project: string | undefined
  for (let i = 0; i < options.length; i++) {
    const word = options[i]
    if (word === '--project' && options[i + 1] !== undefined) project = options[++i]
    else if (word?.startsWith('--project=')) project = word.slice('--project='.length)
    else throw usage(`${verb}: unknown argument ${word}`, help)
  }
  if (project === undefined) throw usage(`${verb}: --project is required`, help)
  return { project, command: [...command], kind }
}
