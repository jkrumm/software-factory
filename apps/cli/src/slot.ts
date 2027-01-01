import { existsSync, statSync, truncateSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { send } from '@software-factory/client'
import {
  DEFAULT_SLOT_RUN_MS,
  MakeCall,
  type RemoteGrant,
  Slot,
  type StepCost,
  STEP_IMAGE_REVISION,
  type StepDisagreement,
  StepHost,
  type StepStart,
  TRUST_AGREEMENTS,
} from '@software-factory/contract'
import { usage } from './exit.ts'
import { windowWaitsOn } from './merge-heads.ts'
import { credentialOf } from './credentials.ts'
import { type Endpoint, endpointOf } from './endpoint.ts'
import { type Io } from './operation.ts'
import { collectJunit } from './junit.ts'
import { footprintMibOf, footprintReader } from './footprint.ts'
import { alivePid, cpuOfRun, lastTree, readProcesses, treeMeter, treeOf as processTreeOf } from './process-tree.ts'
import { type LocalTry, localSlots, quickSlot } from './local-slots.ts'
import {
  couldNotStart,
  looksLikeHostsRed,
  browserNeverStarted,
  ranOutOfDisk,
  ranOutOfSpawnMemory,
  lacksDependency,
  offlineLine,
  redOf,
  hostLabel,
  namesAbsolutePath,
  pathOutside,
  remoteUrl,
  makeCommandOf,
  makeLines,
  namesSecret,
  portableCommand,
  portableShell,
  repoBunOf,
  treeWithout,
  worktreeTree,
} from './remote-step.ts'
import { runStep } from './box/step.ts'
import { splitRedirect } from './redirect.ts'
import { keptByWords, runsBrowserTest } from './command-home.ts'
import { slotHomeNow, slotHomeVerb } from './slot-home.ts'
import { declaredRemote, declaresNative, ownImageCalls, ownSlotsCheck, relayStepOf } from './own-slots.ts'
import { callerCwd } from './caller-cwd.ts'
import { remoteLeadIn } from './lead-remote.ts'
import { type Relayed, remoteStepVerb } from './lead-step.ts'
import { answeredByRun, commandKeyOf, recordOutputs } from './green.ts'
import { HOLDER_ENV, type Holder, holderAbove, noteWait, queuedMs, takeTurn, turnOf } from './slot-holder.ts'
import { restartPatience } from './restart-wait.ts'
import { type Part, PART_ENV, partOf, runParts, SIBLING_RED, ENDED_FOR_SIBLING } from './slot-split.ts'

/** How long a caller waits for a slot before it gives up with `EX_TEMPFAIL` (`FACTORY_SLOT_WAIT_MS`). */
const DEFAULT_SLOT_WAIT_MS = 45 * 60_000
/** The exit code of a wait that ran out: sysexits `EX_TEMPFAIL`, "try again later". The command did not run. */
export const EX_TEMPFAIL = 75
/** The exit code of a command killed for running past its limit: as `timeout(1)` reports it. */
const EX_RUN_LIMIT = 124
/** The exit code of a command killed at the memory ceiling: 128 + SIGKILL, as a step host reports its own ceiling. */
const EX_MEMORY_LIMIT = 137
/**
 * What one step on this host may hold in footprint (`FACTORY_SLOT_MEMORY_MIB`). In the footprints recorded per step and
 * minute up to 2026-12-10 (`host_class_samples`, whole gates among them) the heaviest sound one peaked near 10 GiB and
 * every one past 12 GiB was a `bun` that kept growing, to 107 GiB at most.
 */
const DEFAULT_STEP_MEMORY_MIB = 16 * 1024
/** After SIGTERM a command's process group has this long to end before it gets SIGKILL (`FACTORY_SLOT_KILL_GRACE_MS`). */
const DEFAULT_KILL_GRACE_MS = 5_000
/** The run limit of a quick run (`--quick`): what keeps the lane short. `FACTORY_SLOT_RUN_MS` only lowers it. */
const QUICK_RUN_LIMIT_MS = 2 * 60_000
export const quickLimitMs = (envLimit: number | undefined): number =>
  Math.min(envLimit ?? QUICK_RUN_LIMIT_MS, QUICK_RUN_LIMIT_MS)
/** The way past the line, said to a caller the moment it has to queue. */
const QUICK_HINT = `a run of a few test files need not queue: \`factory slot run --quick -- <command>\` (stopped after ${QUICK_RUN_LIMIT_MS / 60_000} min)`
/** What a quick run's step name ends with in the cost ledger, apart from the full step's. */
const QUICK_SUFFIX = ' quick'
/** The name of an Apple step (`<repo>-apple`, `<project> apple`): the server's `exclusiveStepOf`. */
const APPLE_STEP = /(^|[\s-])apple$/
const SLOT_USAGE =
  'usage: slot run [--quick | --off-mini [--relayed]] [--mac] [--again] [--confirm] [--name <label>] -- <cmd> [args…]'
/** The longest run limit the server takes. */
const MAX_RUN_LIMIT_MS = 24 * 3_600_000
/** How often the grace wait looks whether the group has ended. */
const GRACE_POLL_MS = 50
/** How often a waiter asks again (`FACTORY_SLOT_POLL_MS`). */
const DEFAULT_SLOT_POLL_MS = 1_000
/** The server lets a waiter lapse after 15 s, so the poll stays well inside that. */
const MIN_SLOT_POLL_MS = 100
const MAX_SLOT_POLL_MS = 5_000
/** A waiter behind the first one asks this much less often: each ask sizes the whole line behind the capacity lock. */
const BEHIND_POLL_FACTOR = 5
/** The next ask of a queued caller: at the poll while first in line, else up to the longest poll. */
export const queuedPollMs = (pollMs: number, ahead: number): number =>
  ahead === 0 ? pollMs : Math.min(MAX_SLOT_POLL_MS, pollMs * BEHIND_POLL_FACTOR)
/** The server refuses a longer `stays` (`SlotBody`). */
const MAX_STAYS = 300
/** The server refuses a longer slot name (`SlotBody`). */
const MAX_SLOT_NAME = 200
/** The lease is renewed this often while the command runs (`FACTORY_SLOT_RENEW_MS`); the server lets it lapse after 30 s. */
const DEFAULT_RENEW_MS = 10_000
const MIN_RENEW_MS = 50
/** How often the command's process tree is measured while it runs. */
const MEASURE_MS = 3_000

const number = (value: string | undefined, fallback: number): number => {
  const n = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 0 ? n : fallback
}

/** `FACTORY_SLOT_RUN_MS`: a positive number of ms (at most 24 h), else nothing. */
const limitOf = (value: string | undefined): number | undefined => {
  const n = Math.floor(Number(value))
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_RUN_LIMIT_MS) : undefined
}

/** `30 min` for whole minutes, else `45 s`, else `500 ms`. */
function describeLimit(ms: number): string {
  if (ms % 60_000 === 0) return `${ms / 60_000} min`
  if (ms % 1000 === 0) return `${ms / 1000} s`
  return `${ms} ms`
}

/** The command leads its own process group (`detached`): a signal goes to all of it, or to the command alone if that fails. */
export function signalGroup(
  proc: { pid: number; kill: (signal: NodeJS.Signals) => void },
  signal: NodeJS.Signals,
): void {
  try {
    process.kill(-proc.pid, signal)
  } catch {
    try {
      proc.kill(signal)
    } catch {
      // already gone
    }
  }
}

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

const signalPid = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal)
  } catch {
    // already gone
  }
}

/** The processes a command started and still has as a parent, now (the command itself included when `ps` sees it); null when `ps` fails. */
async function treeNow(pid: number, list: typeof readProcesses): Promise<number[] | null> {
  const rows = await list()
  return rows === null ? null : processTreeOf(rows, pid).map((row) => row.pid)
}

/**
 * Ends a command past its run limit: SIGTERM to its process group and to every process it started (a child that moved to
 * a group of its own is still reached), SIGKILL to what is left after the grace. Each wait is bounded by the grace. Returns
 * the pids still alive at the end: a process in an uninterruptible disk wait ends only when that wait does, and the
 * caller reports it and goes on. A process whose parent exited before the kill is not in the tree and gets only what its
 * group gets; if `ps` cannot be read, `warn` says so and the group alone is signalled.
 */
export async function stopCommand(
  proc: { pid: number; kill: (signal: NodeJS.Signals) => void },
  options: { graceMs: number; warn: (line: string) => void; list?: typeof readProcesses },
): Promise<number[]> {
  const tree = await treeNow(proc.pid, options.list ?? readProcesses)
  if (tree === null)
    options.warn("factory: could not list the command's processes (ps failed); only its process group is stopped\n")
  const pids = [...new Set([proc.pid, ...(tree ?? [])])]
  const busy = (): boolean => groupAlive(proc.pid) || pids.some(alivePid)
  const sendAll = (signal: NodeJS.Signals): void => {
    signalGroup(proc, signal)
    for (const pid of pids) signalPid(pid, signal)
  }
  const waitGone = async (): Promise<void> => {
    const until = Date.now() + options.graceMs
    while (busy() && Date.now() < until) await sleep(GRACE_POLL_MS)
  }
  sendAll('SIGTERM')
  await waitGone()
  if (busy()) sendAll('SIGKILL')
  await waitGone()
  return pids.filter(alivePid)
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A package install writes `node_modules` into the tree it runs in, which no step returns from a host: it stays on the mini. A verb
 * anywhere after the program counts (a flag may come first); a word that only looks like one keeps the step on the mini. The
 * program may stand behind `env` words or inside a shell's line (`env A=1 /bin/zsh -c 'cd x && bun install'`). */
const INSTALLERS = new Set(['bun', 'npm', 'pnpm', 'yarn'])
const INSTALL_VERBS = new Set(['install', 'i', 'add', 'ci'])
const installsDependencies = (command: readonly string[]): boolean => {
  const calls = command.some((argument) => /\s/.test(argument))
    ? command.flatMap((a) => a.split(/&&|\|\||[;|&\n()]/))
    : []
  return [command, ...calls.map((call) => call.split(/[\s'"`]+/))].some((words) => {
    const program = words.findIndex((word) => INSTALLERS.has(word.split('/').pop() ?? word))
    return program !== -1 && words.slice(program + 1).some((word) => INSTALL_VERBS.has(word))
  })
}

/** The host a run ran on, as its start and end lines name it: the grant's host, or this machine when no server granted one. */
const hostName = (host: string | null): string => (host === null ? 'this machine' : hostLabel(host))

/** The exit code a child's end stands for: its own, or 128 plus the signal that killed it, as a shell reports it. */
export function exitCodeOf(proc: { exitCode: number | null; signalCode: NodeJS.Signals | number | null }): number {
  if (proc.exitCode !== null) return proc.exitCode
  const signal = typeof proc.signalCode === 'string' ? constants.signals[proc.signalCode] : proc.signalCode
  return 128 + (signal ?? 1)
}

/**
 * What one call to the server came back with: the slot, or why the server is of no use. `away`: a server that is not
 * there (unreachable, timed out, a 5xx), which a restart explains and a caller waits out; otherwise it answered with
 * something this CLI cannot use (a refused token, a body it does not know), and waiting would change nothing.
 */
type Asked =
  | { kind: 'slot'; slot: Slot }
  | { kind: 'outage'; why: string; away: boolean }
  /** `--off-mini` only: nothing will ever grant it */
  | { kind: 'never'; why: string }
  /** a remote lead's declared step only: the server sends it off the lead's host */
  | { kind: 'relay'; why: string }

/**
 * Asks until the slot is granted. `granted`: it is ours. `open`: run without one (the wait ran out under
 * `FACTORY_SLOT_OPEN=1`). `stopped`: this process was told to stop. A number is the exit code of a wait that ran out,
 * `EX_TEMPFAIL`: the command does not run. `outage`: the server is gone, and the command runs (`onHost`: under one of the
 * host's own slots, which the caller releases).
 *
 * A server that is away is waited for first, as every other CLI call does (`restartWaitMs`: 90 s, longer while a deploy
 * runs): a restart is over by then and the callers take their slots from it. Past that, and at once when the server
 * answered with something unusable, the host-local slots are taken (`takeLocal`), each poll asking the server again so a
 * server that comes back takes the line over. `--off-mini` takes no host-local slot: past the wait, and at once when the
 * server answered with something unusable, it ends with `EX_TEMPFAIL`.
 */
export async function acquire(input: {
  ask: () => Promise<Asked>
  io: Io
  waitMs: number
  pollMs: number
  open: boolean
  restartWaitMs: () => number
  takeLocal: () => LocalTry
  engage: () => void
  stopped: () => boolean
  /** `--off-mini`: a server that stays away ends the wait with `EX_TEMPFAIL`; a host-local slot is the mini's, never taken */
  offMini: boolean
}): Promise<'granted' | 'open' | 'stopped' | 'relay' | { outage: string; onHost: boolean } | number> {
  const { ask, io, waitMs, pollMs, open } = input
  const started = Date.now()
  const deadline = started + waitMs
  const seconds = Math.round(waitMs / 1000)
  let queued = false
  // The kinds of wait said so far: the server's `kind`, else (an older server) the reason. Either with its figures taken
  // out: a load or memory figure that moves is still the same reason.
  const said = new Set<string>()
  let awaySince: number | undefined
  let waitingForServer = false
  let waitingForLocal = false
  for (;;) {
    input.engage()
    const answer = await ask()
    if (answer.kind === 'never' || (input.offMini && answer.kind === 'outage' && !answer.away)) {
      io.err(`factory: no step off the mini: ${answer.why}\n`)
      return EX_TEMPFAIL
    }
    if (answer.kind === 'outage') {
      awaySince ??= Date.now()
      const waiting = answer.away && Date.now() - awaySince + pollMs <= input.restartWaitMs()
      if (!waiting && input.offMini) {
        io.err(`factory: no step off the mini: ${answer.why}\n`)
        return EX_TEMPFAIL
      }
      if (waiting) {
        if (!waitingForServer) {
          waitingForServer = true
          io.err(`factory: test-slot server not answering (${answer.why}); waiting for it to come back\n`)
        }
      } else {
        const local = input.takeLocal()
        if (local === 'taken') return { outage: answer.why, onHost: true }
        if (typeof local === 'object') {
          io.err(`factory: no local test slot (${local.unavailable})\n`)
          return { outage: answer.why, onHost: false }
        }
        if (!waitingForLocal) {
          waitingForLocal = true
          io.err(`factory: test-slot server not answering (${answer.why}); queued for a host-local slot\n`)
        }
      }
      if (input.stopped()) return 'stopped'
      if (Date.now() >= deadline) break
      await sleep(pollMs)
      continue
    }
    awaySince = undefined
    if (answer.kind === 'relay') {
      io.err(`factory: off this host: ${answer.why}\n`)
      return 'relay'
    }
    if (answer.slot.granted) {
      if (queued) io.err(`factory: got a test slot after ${Math.round((Date.now() - started) / 1000)}s\n`)
      // a pinned call granted on the mini: the server says why the pin did not go
      if (answer.slot.why !== null) io.err(`factory: ${answer.slot.why}\n`)
      return 'granted'
    }
    const why = answer.slot.why
    // The all-busy case keeps its wording; any other reason is said as the server gave it, once per kind of reason.
    const reason = why === null || why.startsWith('all ') ? 'all busy' : why
    const kind = (answer.slot.kind ?? reason).replace(/\d+(\.\d+)?/g, '')
    if (!queued) {
      queued = true
      said.add(kind)
      io.err(
        `factory: queued for a test slot (${reason}, ${answer.slot.ahead} waiting ahead); waiting up to ${Math.round(waitMs / 60_000)} min\n`,
      )
      io.err(`factory: ${QUICK_HINT}\n`)
    } else if (!said.has(kind)) {
      said.add(kind)
      io.err(`factory: still queued for a test slot (${reason}, ${answer.slot.ahead} waiting ahead)\n`)
    }
    if (input.stopped()) return 'stopped'
    if (Date.now() >= deadline) break
    await sleep(queuedPollMs(pollMs, answer.slot.ahead))
  }
  if (open) {
    io.err(`factory: no test slot within ${seconds}s; running without one (FACTORY_SLOT_OPEN=1)\n`)
    return 'open'
  }
  io.err(`factory: no test slot within ${seconds}s; not running (set FACTORY_SLOT_OPEN=1 to run anyway)\n`)
  return EX_TEMPFAIL
}

/**
 * Waits for the quick lane's one place (a lock file on this host: no server is asked, so it works while the server is
 * down). The same wait and the same exits as the line: `EX_TEMPFAIL` past `waitMs` without running the command, unless
 * `open`. A host that cannot make the lock file runs the command without it, one line on stderr.
 */
async function acquireQuick(input: {
  take: () => LocalTry
  io: Io
  waitMs: number
  pollMs: number
  open: boolean
  stopped: () => boolean
}): Promise<'taken' | 'open' | 'stopped' | number> {
  const { io, waitMs } = input
  const deadline = Date.now() + waitMs
  let queued = false
  for (;;) {
    const tried = input.take()
    if (tried === 'taken') return 'taken'
    if (typeof tried === 'object') {
      io.err(`factory: no quick lane (${tried.unavailable}); running without one\n`)
      return 'open'
    }
    if (!queued) {
      queued = true
      io.err(
        `factory: queued for the quick lane (another quick run holds it); waiting up to ${Math.round(waitMs / 60_000)} min\n`,
      )
    }
    if (input.stopped()) return 'stopped'
    if (Date.now() >= deadline) break
    await sleep(input.pollMs)
  }
  const seconds = Math.round(waitMs / 1000)
  if (input.open) {
    io.err(`factory: no quick lane within ${seconds}s; running without it (FACTORY_SLOT_OPEN=1)\n`)
    return 'open'
  }
  io.err(`factory: no quick lane within ${seconds}s; not running (set FACTORY_SLOT_OPEN=1 to run anyway)\n`)
  return EX_TEMPFAIL
}

/** The finished step's cost, appended to the server's ledger. Best effort: a failure changes nothing. */
async function reportCost(input: {
  endpoint: Endpoint
  path: string
  token: string | undefined
  cost: StepCost
}): Promise<void> {
  try {
    await send({ ...input.endpoint, method: 'POST', path: `${input.path}/cost`, body: input.cost, token: input.token })
  } catch {
    // the ledger is a convenience
  }
}

/** Whether a run on a step host reached its command. Best effort, as the cost is. */
async function reportStart(input: {
  endpoint: Endpoint
  path: string
  token: string | undefined
  run: StepStart
}): Promise<void> {
  try {
    await send({ ...input.endpoint, method: 'POST', path: `${input.path}/start`, body: input.run, token: input.token })
  } catch {
    // an older server has no such route
  }
}

/** Runs git in a directory; null when it fails (not a repository, no git). */
async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const proc = Bun.spawn(['git', '-C', cwd, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
    const out = await new Response(proc.stdout).text()
    return (await proc.exited) === 0 ? out.trim() : null
  } catch {
    return null
  }
}

/** A red run on a step host: what it failed on, and the tree it ran on (the snapshot's tree, the carried paths in it). */
interface RedOnHost {
  confirm: StepDisagreement
  /** a red the mini can agree with: one that is not the host's own fault, and no run that only wrote files */
  judged: boolean
  tree: string | null
  carry: readonly string[]
  /** what the step copies back: left out of the trees compared, since the copy and the mini's run rewrite it */
  returns: readonly string[]
  /** another step host can confirm it: not a run that wrote files or wanted the network, which only the mini answers */
  elsewhere: boolean
}

/** What a red off the mini failed on, in brackets: its first tests, else its first error line. */
function failedOn(red: RedOnHost): string {
  const { tests, firstError } = red.confirm
  const failed = tests.slice(0, 3).map((t) => t.name)
  if (failed.length === 0) return firstError === undefined ? '' : ` (${firstError})`
  const more = tests.length > failed.length ? ` and ${tests.length - failed.length} more` : ''
  return ` (${failed.join(', ')}${more})`
}

/** The last line of a run that was green after a red off the mini: which red does not count, and why the exit is 0. */
function overruledLine(input: { name: string; host: StepHost; red: RedOnHost; ranOn: string }): string {
  return `factory: "${input.name}" was red on ${hostLabel(input.host)}${failedOn(input.red)} and green on ${input.ranOn}: the green run is the answer (exit 0), the red above does not fail the step\n`
}

/** Why a relayed step's red is left unjudged: no second step host agreed with it, so the caller runs the step itself. */
const unconfirmedRelayedWhy = (host: StepHost, red: RedOnHost): string =>
  `no verdict: red on ${hostLabel(host)}${failedOn(red)} and no second step host confirmed it`

/** The last line of a call whose run on a step host was left unjudged: no slot on the mini came in time. */
function unconfirmedLine(input: { name: string; host: StepHost; red: RedOnHost; exitCode: number }): string {
  const { wrote } = input.red.confirm
  const result = wrote === undefined ? `was red${failedOn(input.red)}` : 'wrote files'
  return `factory: "${input.name}" ${result} on ${hostLabel(input.host)}, and the mini did not run it to confirm (exit ${input.exitCode})\n`
}

/**
 * The tree the worktree at `cwd` holds as a step host's snapshot records it. Null when there is no worktree or git cannot
 * say: the tree is then unknown, and no red is confirmed on it.
 */
async function treeOf(
  cwd: string | undefined,
  carry: readonly string[],
  returns: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  if (cwd === undefined) return null
  const root = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (root === null) return null
  const written = await worktreeTree({ root, carry: [...carry, ...returns], env })
  return 'tree' in written ? treeWithout({ root, tree: written.tree, paths: returns, env }) : null
}

/**
 * The code a step runs on: `HEAD`, and whether tracked files differ from it. Read before the command starts (the tests
 * may write files). A flake is the same code with both results, so a dirty tree is not evidence of one; untracked files
 * do not make a tree dirty (a log the caller redirects into the worktree would). `branch` tells a maintenance branch's gate
 * from the default branch's; a detached HEAD has none.
 */
async function codeOf(cwd: string | undefined): Promise<{ commit?: string; dirty?: boolean; branch?: string }> {
  if (cwd === undefined) return {}
  const [commit, status, branch] = await Promise.all([
    git(cwd, ['rev-parse', 'HEAD']),
    git(cwd, ['status', '--porcelain', '--untracked-files=no']),
    git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']),
  ])
  if (!commit) return {}
  return { commit, ...(status === null ? {} : { dirty: status !== '' }), ...(branch ? { branch } : {}) }
}

/**
 * The environment a slot's command runs with: the caller's PATH, then `$HOME/.cargo/bin` where rustup put one. A session's
 * PATH on the mini omits it, so a Rust repo's check under a slot found no `cargo` (exit 127). Appended, so a binary the
 * caller's PATH already holds still wins; unchanged where the directory is absent or already listed.
 */
export function slotEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  if (!env.HOME) return { ...env }
  const cargo = join(env.HOME, '.cargo', 'bin')
  const listed = (env.PATH ?? '').split(':').includes(cargo)
  if (listed || !existsSync(cargo)) return { ...env }
  return { ...env, PATH: env.PATH ? `${env.PATH}:${cargo}` : cargo }
}

/**
 * Set on a `make` a lead wrapped itself (not one a recipe slotted: `MAKELEVEL`), to the command to run instead. A
 * `slot run` that finds it under a held slot proves the target takes its own slots, which no reading of a Makefile does.
 */
const WRAPPED_MAKE = 'FACTORY_SLOT_WRAPPED_MAKE'

function wrappedMake(program: string, args: readonly string[], env: Io['env']): Record<string, string> {
  const lead = env.FACTORY_SESSION?.startsWith('lead-') === true
  if (!lead || Number(env.MAKELEVEL ?? 0) > 0 || program.split('/').pop() !== 'make') return {}
  return { [WRAPPED_MAKE]: ['make', ...args].join(' ') }
}

/** A command that takes no slot here (its caller holds one, or it takes its own): run as it is, the exit code is its own. */
async function runHeld(program: string, args: string[], io: Io): Promise<number> {
  const { [WRAPPED_MAKE]: wrapped, ...env } = io.env
  if (wrapped)
    io.err(
      `factory: this make target takes its own test slots, so the outer \`factory slot run\` made it all one slot; run it unwrapped: ${wrapped}\n`,
    )
  try {
    const child = Bun.spawn([program, ...args], {
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
      env: slotEnv(env),
    })
    return exitCodeOf({ exitCode: await child.exited, signalCode: child.signalCode })
  } catch (error) {
    io.err(`factory: cannot run ${program}: ${error instanceof Error ? error.message : String(error)}\n`)
    return 127
  }
}

/**
 * One line when a step declared `remote: true` runs inside a held slot, so it is not placed: nothing else would say why
 * it did not leave. Silent where the caller kept it here itself, in CI, and on a step host (`FACTORY_STEP_CORES`).
 */
async function sayHeld(name: string, command: readonly string[], io: Io): Promise<void> {
  const { CI, FACTORY_STEP_CORES, FACTORY_SLOT_HOST, FACTORY_SLOT_REMOTE } = io.env
  if (CI || FACTORY_STEP_CORES || FACTORY_SLOT_HOST === 'mini' || FACTORY_SLOT_REMOTE === '0') return
  const cwd = callerCwd()
  if (cwd === undefined) return
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])) ?? cwd
  if (!declaredRemote(name, makeCallOf(portableCommand(command)), root)) return
  io.err(
    `factory: "${name}" is declared remote: true but stays on this host: its caller already holds a slot. If an outer \`factory slot run\` wraps the whole check, run the check bare (project.yaml checks.ownSlots: true, so a lead's own wrap takes no slot)\n`,
  )
}

/** Make's own flags a step's recipe adds, which change neither what runs nor its values. */
const QUIET_MAKE_FLAG = /^(-s|--silent|--no-print-directory)$/

/** The command as a step the mini can run for a remote lead (`relayStepOf`): only from the worktree's own root. */
async function relayOf(name: string, command: readonly string[], cwd: string): Promise<Relayed | null> {
  const make = makeCommandOf(command.filter((word) => !QUIET_MAKE_FLAG.test(word)))
  if (make === null || (await git(cwd, ['rev-parse', '--show-prefix'])) !== '') return null
  const found = relayStepOf(name, make, cwd)
  return found === null ? null : { found, make }
}

/** A `make` option whose value is the next word, short ones possibly bundled (`-sC dir`). */
const MAKE_VALUE_OPTION = /^(-[A-Za-z]*[CfIoW]|--(directory|file|makefile))$/
/** A `make` option that takes the next word only when that is a number (`-j 4`). */
const MAKE_NUMBER_OPTION = /^(-[A-Za-z]*[jl]|--(jobs|load-average))$/

/** The package managers whose `run <script>` names the step. */
const PACKAGE_MANAGERS = new Set(['npm', 'bun', 'pnpm', 'yarn'])

/**
 * The name of a step run without `--name`: the program, for `make` its targets too (`make check-fast`, `make lint+test`)
 * and for a package manager its script (`npm typecheck`, `npm test`), so the step costs do not read every target as one
 * step and a `budgets.fast` finds the runs of its check.
 */
export function unnamedStep(program: string, args: readonly string[]): string {
  const base = program.slice(program.lastIndexOf('/') + 1)
  if (PACKAGE_MANAGERS.has(base)) {
    const [verb, script] = args
    if (verb === 'run' && script !== undefined && !script.startsWith('-')) return `${base} ${script}`
    return base === 'npm' && verb === 'test' ? 'npm test' : program
  }
  if (base !== 'make') return program
  const targets: string[] = []
  for (let i = 0; i < args.length; i++) {
    const word = args[i] ?? ''
    if (MAKE_VALUE_OPTION.test(word)) i++
    else if (MAKE_NUMBER_OPTION.test(word) && /^\d/.test(args[i + 1] ?? '')) i++
    else if (!word.startsWith('-') && !word.includes('=')) targets.push(word)
  }
  return targets.length === 0 ? 'make' : `make ${targets.join('+')}`
}

/** A make target or a variable assignment as typed: what a call that is one declared step is made of. */
const MAKE_TARGET = /^[\w.%+/:][\w.%+/:-]*$/
const MAKE_ASSIGNMENT = /^([A-Za-z_]\w*)=/

/**
 * The call `make <target>` with variable assignments at most, nothing else: no flag, no second target, no shell, no `-C`.
 * Said to the server, which runs it as the declared step of that target whatever the label says. Null for any other command:
 * a guess would run another command's step off the mini and lose its files.
 */
export function makeCallOf(command: readonly string[]): MakeCall | null {
  const [program, ...args] = command
  if (program !== 'make') return null
  const targets: string[] = []
  const vars: string[] = []
  for (const word of args) {
    const assigned = MAKE_ASSIGNMENT.exec(word)?.[1]
    if (assigned !== undefined) vars.push(assigned)
    else if (MAKE_TARGET.test(word)) targets.push(word)
    else return null
  }
  const [target, ...others] = targets
  if (target === undefined || others.length > 0) return null
  const parsed = MakeCall.safeParse({ target, vars })
  return parsed.success ? parsed.data : null
}

/**
 * `factory slot run [--again] [--name <label>] -- <cmd> [args…]`: takes one of the host's test slots from the server, runs the
 * command with this process's own stdin, stdout and stderr, renews the lease while it runs and gives the slot back when
 * it ends or this process is told to stop. The exit code is the command's. **An outage never opens the gate for everyone
 * at once.** A server that does not answer is waited for first, as every CLI call waits out a restart (90 s,
 * `FACTORY_RESTART_WAIT_MS`; 10 minutes while a deploy holds its lock), the caller asking again each poll so it takes its
 * slot from the server the moment that is back. A server still gone after that runs the command under one of
 * `FACTORY_SLOTS` (default 2) host-local slots, lock files taken the way the deploy lock is (a dead holder is reclaimed), so
 * the work that repairs a dead factory is never blocked for good and the host is never flooded; a host that cannot make the
 * lock files runs it without a slot, one line on stderr. A command that runs keeps running whatever the server does.
 * **Closed on contention:** no slot within `FACTORY_SLOT_WAIT_MS` (45 min) is one stderr line and exit 75 without
 * running the command, unless `FACTORY_SLOT_OPEN=1` says to run it anyway. A command that runs past its run limit
 * (`FACTORY_SLOT_RUN_MS`, else the project's `slots.run`, else 30 min; the server resolves it) has its whole process
 * group and every process it started sent SIGTERM, then SIGKILL after `FACTORY_SLOT_KILL_GRACE_MS` (5 s), and the exit code is 124.
 * On macOS a command whose process tree holds more memory than the ceiling (footprint, so compressed and swapped pages
 * count; `FACTORY_SLOT_MEMORY_MIB`, 16 GiB) is stopped the same way and exits 137.
 * `quick` (`--quick`) takes the quick lane's one place instead of a test slot: no line, no server grant, a run limit of
 * 2 min, and a cost recorded as the step `<name> quick` so the full step's learned size stays its own.
 * **A slot call under another one's command** (`slot-holder.ts`): an Apple step under an Apple holder runs in its
 * class, a nested call's wait in the line is not counted against the run limit above it, and the holder above takes no
 * place while the nested call waits or runs.
 * **A lead's check that takes its own slots** (`checks.ownSlots`, `own-slots.ts`) runs as it is, so each of its steps queues and is
 * placed on its own.
 * **A step already run on the same tree answers at once:** the same step, command, environment and directory on the
 * same tree as the newest run of that step in that directory, within the last day (its environment as `green.ts`
 * keys it: session variables and the PATH links of fnm and rm-guard aside). A green one prints one line naming that
 * run and exits 0 with no slot. A red one with stored failed tests prints them and exits with its code; a red of a lost
 * host, a stop, a limit or a memory kill, or one off the mini that nothing confirmed, answers nobody.
 * `--again` (`FACTORY_SLOT_AGAIN=1`, for a call inside a Makefile) runs it.
 * **A red off the mini is confirmed** on another step host that takes the step at once (red again is the answer), else on
 * the mini, which also judges when the two hosts disagree, unless the grant says the step's reds on that host have proven true
 * (`redCounts`): `--confirm` or `FACTORY_SLOT_CONFIRM=1` runs it anyway. **`--relayed`** (with `--off-mini`: the step of a
 * lead on another machine) has no mini to confirm on: a second step host does, else the call exits 75 and the lead runs
 * the step itself.
 */
async function slotRun(
  input: {
    name?: string
    quick: boolean
    again: boolean
    confirm: boolean
    offMini: boolean
    /** the step of a lead on another machine: its red is confirmed before it is that lead's answer */
    relayed: boolean
    /** the command needs macOS: it stays on the mini, and its placement says so */
    mac: boolean
    command: string[]
    /** set in the process that runs one part of a step run in parts */
    part?: Part | undefined
    /** told when this part was ended for another part's red, not by its own command */
    onCancelled?: () => void
  },
  io: Io,
): Promise<number> {
  const { part } = input
  const [program, ...args] = input.command
  if (!program) throw usage(SLOT_USAGE)
  const forceConfirm = input.confirm || io.env.FACTORY_SLOT_CONFIRM === '1'
  // `--off-mini`: a step host or nothing. Exit 75 says no host judged the command, whatever the cause.
  // Over a lead's socket the command runs in its container, off the mini already, and the grant reads as one on the mini.
  const offMini = input.offMini && endpointOf(io.env).unix === undefined
  const relayed = offMini && input.relayed
  const notOffMini = (why: string): number => {
    io.err(`factory: "${input.name ?? program}" did not run off the mini: ${why}\n`)
    return EX_TEMPFAIL
  }
  if (offMini && io.env.FACTORY_SLOT_ACTIVE === '1') return notOffMini('this process already holds a slot on the mini')
  // A lead on another machine has no docker: a declared step that needs one runs on the mini, inside an outer slot too.
  const away = remoteLeadIn(io.env)
  if (away && !offMini) {
    const ran = await remoteStepVerb(
      { command: input.command, name: input.name, again: input.again, confirm: input.confirm },
      away,
      io,
      callerCwd(),
    )
    if (ran !== null) return ran
  }
  // its container is Linux, and no grant or held slot moves the command: run, it would fail there for no macOS
  if (away && input.mac)
    throw usage(
      'slot run --mac: this lead host runs the command in a Linux container, so it did not run. A step declared `where: mini` in project.yaml runs on the mini; any other needs this lead there',
      '',
      `factory lead to-mini issue_${away.issue} --attempt ${away.attempt} --reason "a --mac command needs macOS"`,
    )
  // Inside a slot already (a whole check somebody wrapped): the steps below it are that slot's, they do not queue again.
  if (io.env.FACTORY_SLOT_ACTIVE === '1') {
    if (!input.quick) await sayHeld(input.name ?? unnamedStep(program, args), input.command, io)
    return runHeld(program, args, io)
  }
  // A lead's check that takes slots inside holds none around them, or every step of it would stay with this one on the
  // mini. Leads only: the hygiene passes read the outer slot's exit 75 ("no slot"), which `make` turns into 2.
  if (!offMini && !input.quick && io.env.FACTORY_SESSION?.startsWith('lead-')) {
    const own = ownSlotsCheck(input.command, callerCwd())
    if (own.kind === 'unread') io.err(`factory: project.yaml cannot be read (${own.why}); the command takes one slot\n`)
    if (own.kind === 'yes') {
      io.err(
        `factory: "${input.command.join(' ')}" takes its own test slots (project.yaml checks.ownSlots); it runs without an outer one\n`,
      )
      return runHeld(program, args, io)
    }
  }

  const name = (input.name ?? unnamedStep(program, args)).slice(0, MAX_SLOT_NAME)
  const seen = await holderAbove({ env: io.env })
  if (seen.kind === 'unread')
    io.err(`factory: the slot run above this call cannot be read (${seen.why}); this call queues as its own\n`)
  const above = seen.kind === 'held' ? seen.holder : null
  // the Apple class is one at a time: a step under its own holder would wait for it until the holder is killed
  if (above?.turn !== undefined && !offMini && APPLE_STEP.test(name)) {
    const pollMs = number(io.env.FACTORY_SLOT_POLL_MS, DEFAULT_SLOT_POLL_MS)
    const turn = await takeTurn({ lock: above.turn, pollMs: Math.max(MIN_SLOT_POLL_MS, pollMs) })
    if ('failed' in turn) {
      io.err(`factory: "${name}" did not run: no turn in the Apple slot its caller holds (${turn.failed})\n`)
      return EX_TEMPFAIL
    }
    io.err(`factory: "${name}" runs in the Apple slot its caller already holds\n`)
    const own: Holder = { ...above, pid: process.pid, turn: turnOf(above.waits) }
    try {
      return await runHeld(program, args, {
        ...io,
        env: { ...io.env, FACTORY_SLOT_ACTIVE: '1', [HOLDER_ENV]: JSON.stringify(own) },
      })
    } finally {
      turn.release()
    }
  }

  const endpoint = endpointOf(io.env)
  const { token, failure } = await credentialOf(io.env)
  // `factory slot home --off`: while set, steps wait for a step host, the quick lane among them (it is the mini's)
  const switchAt = away || offMini ? null : await slotHomeNow(io.env)
  if (switchAt !== null && 'unread' in switchAt)
    io.err(`factory: the switch of factory slot home cannot be read, so it does not hold: ${switchAt.unread}\n`)
  const switchedOff = switchAt !== null && 'until' in switchAt
  // an Apple step is one at a time on the host (its simulators and signing keychain): the quick lane does not hold that
  const quick = input.quick && !APPLE_STEP.test(name) && !switchedOff
  if (input.quick && !quick)
    io.err(
      switchedOff
        ? 'factory: test steps are off the mini (factory slot home), so --quick queues like any step\n'
        : 'factory: an Apple step takes no quick lane (one at a time on this host); it queues\n',
    )
  const newId = (): string => `${process.pid}-${crypto.randomUUID()}`
  const id = part?.id ?? newId()
  const waitMs = number(io.env.FACTORY_SLOT_WAIT_MS, DEFAULT_SLOT_WAIT_MS)
  const open = io.env.FACTORY_SLOT_OPEN === '1'
  const pollMs = Math.min(
    MAX_SLOT_POLL_MS,
    Math.max(MIN_SLOT_POLL_MS, number(io.env.FACTORY_SLOT_POLL_MS, DEFAULT_SLOT_POLL_MS)),
  )
  const path = `/slots/${encodeURIComponent(id)}`
  const envLimit = limitOf(io.env.FACTORY_SLOT_RUN_MS)
  const graceMs = number(io.env.FACTORY_SLOT_KILL_GRACE_MS, DEFAULT_KILL_GRACE_MS)
  const ceilingMib = number(io.env.FACTORY_SLOT_MEMORY_MIB, DEFAULT_STEP_MEMORY_MIB)
  const cwd = callerCwd()
  // Once the command runs under a slot, its process tree is measured and the renewals carry the sizes.
  let meter: ReturnType<typeof treeMeter> | undefined
  // The limit the server resolved for the grant; a server that does not say leaves it to the env or the default.
  let grantedRunMs: number | undefined
  // A grant off the mini (issue 1793): how to run the step there. `notOn`: the hosts that failed this call.
  let remoteGrant: RemoteGrant | null = null
  let remoteSlot: number | null = null
  let remoteHost: StepHost | null = null
  // the host the server last granted the call: named on the start and end lines of a run
  let grantedHost: string | null = null
  let runningRemote = false
  const notOn: StepHost[] = []
  // set once only the mini's result can answer (a red or a command that could not start off it)
  // why the step must stay on the mini after a run off it: named by the kind of failure, read as its placement
  let offWhy = 'back on the mini after a run off it'
  let miniOnly = false
  // `FACTORY_SLOT_HOST`: `mini` or a step host's name
  const pin = StepHost.safeParse(io.env.FACTORY_SLOT_HOST).data
  // only the worktree travels: a command that names a path outside it is never offered a place off the mini
  const command = [program, ...args]
  const byName = portableCommand(command)
  const hostTool = byName.some((argument, i) => argument !== command[i])
  // a redirect of the whole command is done here from what streams back, so its target is no path the step needs
  const { command: travelling, redirect, kept } = splitRedirect(portableShell(byName))
  const installs = installsDependencies(command)
  const make = makeCallOf(byName) ?? undefined
  const repoRoot = cwd === undefined ? null : await git(cwd, ['rev-parse', '--show-toplevel'])
  const outside = namesAbsolutePath(travelling) ? pathOutside(travelling, repoRoot) : null
  if (outside !== null && pin !== undefined && pin !== 'mini')
    io.err(`factory: the command names ${outside}, outside the worktree; it runs on the mini\n`)
  // what make would run says what the command does not
  const made =
    cwd === undefined || pin === 'mini' || io.env.FACTORY_SLOT_REMOTE === '0'
      ? { lines: [], whole: true }
      : await makeLines(travelling, cwd, io.env)
  // named in the command, or else what make would run against (the Makefile or the environment says so)
  const url = remoteUrl(travelling) ?? remoteUrl(made.lines)
  // a dry run that did not finish may hide the browser test
  const browser =
    cwd !== undefined && (!made.whole || runsBrowserTest({ lines: [travelling.join(' '), ...made.lines], cwd }))
  if (url !== null && pin !== undefined && pin !== 'mini')
    io.err(`factory: the command reaches ${url}, and a step off the mini has no network; it runs on the mini\n`)
  const secret = namesSecret(command)
  if (secret && pin !== undefined && pin !== 'mini')
    io.err(`factory: the command reads a secret, and none leaves the mini; it runs on the mini\n`)
  // the server cannot see package.json: the bun a step that names none runs with off the mini; no worktree names none
  const repoBun = repoBunOf(repoRoot)
  // the tree travels, so its own word says whether it runs under the native sandbox
  const native = repoRoot !== null && declaresNative(repoRoot)
  // a hold for one branch's red is judged by the branch the step runs on
  const branch = cwd === undefined ? null : await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])
  const keptHome = (): string | null => {
    if (input.mac) return 'it needs macOS (--mac), which only the mini has'
    if (cwd === undefined) return 'the caller has no working directory'
    if (secret) return 'it reads a secret, and none leaves the mini'
    if (outside !== null) return `the command names ${outside}, outside the worktree`
    if (kept !== null) return `the command redirects a part of its line to ${kept}, which a step host does not return`
    if (url !== null) return `the command reaches ${url}, and a step off the mini has no network`
    if (io.env.FACTORY_SLOT_REMOTE === '0') return 'the call sets FACTORY_SLOT_REMOTE=0'
    const worded = keptByWords(command)
    if (worded !== null) return worded
    return miniOnly ? offWhy : null
  }
  const home = offMini ? keptHome() : null
  if (home !== null) return notOffMini(home)
  // a lead on another machine: a declared `remote: true` step the server may send off its host, instead of waiting there
  let relayable: Relayed | null =
    away && !offMini && !quick && part === undefined && pin === undefined && cwd !== undefined && keptHome() === null
      ? await relayOf(name, command, cwd)
      : null
  // a run of a few test files stays its own step, also where the switch took its lane
  const recordedName =
    input.quick && !APPLE_STEP.test(name)
      ? `${name.slice(0, MAX_SLOT_NAME - QUICK_SUFFIX.length)}${QUICK_SUFFIX}`
      : name
  // only a call the worktree's tree fully describes is answered by an earlier run, or answers a later one
  const answerable =
    cwd !== undefined &&
    repoRoot !== null &&
    outside === null &&
    url === null &&
    !secret &&
    redirect === null &&
    kept === null &&
    pin === undefined &&
    !installs &&
    // a part's green says nothing of the other parts: it answers no later call and is answered by none
    part === undefined &&
    // what macOS builds is read later and may be gone, like a step that declares `needs: [mac]`
    !input.mac &&
    !APPLE_STEP.test(name)
  const commandKey = answerable ? commandKeyOf(command, io.env) : undefined
  const treeNowOf = async (): Promise<string | null> => (answerable ? treeOf(cwd, [], [], io.env) : null)
  const again = input.again || forceConfirm || io.env.FACTORY_SLOT_AGAIN === '1'
  if (commandKey !== undefined && !again && cwd !== undefined && repoRoot !== null) {
    const tree = await treeNowOf()
    const answered =
      tree === null
        ? null
        : await answeredByRun({ endpoint, token, name: recordedName, make, cwd, root: repoRoot, tree, commandKey })
    if (answered !== null) {
      io.err(answered.lines)
      return answered.exitCode
    }
  }
  /** what a finished run records to answer by: only a run that left the tree as it was answers a later call */
  const provedBy = async (tree: string | null): Promise<{ tree?: string; commandKey?: string }> => {
    if (tree === null || commandKey === undefined) return {}
    if ((await treeNowOf()) !== tree) return { tree }
    if (cwd !== undefined && repoRoot !== null) await recordOutputs(repoRoot, recordedName, cwd)
    return { tree, commandKey }
  }
  const slotBody = () => ({
    name,
    make,
    cwd,
    limitMs: envLimit,
    rssMib: meter?.rssMib ?? undefined,
    peakRssMib: meter?.peakRssMib ?? undefined,
    // Set once the command runs: a lease that lapsed meanwhile is taken back, not queued for.
    holding: meter || runningRemote ? true : undefined,
    // `FACTORY_SLOT_REMOTE=0` keeps every step of this call on the mini; the server records why a run never left
    ...(keptHome() === null ? { remote: true, native } : { stays: keptHome()?.slice(0, MAX_STAYS) }),
    // an install leaves the mini only for a warm box, where its node_modules stay
    installs: installs ? true : undefined,
    // `stays` then says why, should the mini be the one that confirms
    ...(seekingHost && keptHome() === null ? { confirms: true, stays: offWhy.slice(0, MAX_STAYS) } : {}),
    hostTool: hostTool ? true : undefined,
    browser: browser ? true : undefined,
    offMini: offMini ? true : undefined,
    repoBun,
    branch: branch || undefined,
    pin,
    notOn: notOn.length === 0 ? undefined : notOn,
    relay: relayable ? true : undefined,
    under: above?.id,
    // only a step a held merge window waits for stops others: the holder's own, or the run it waits on (a batch's top)
    landing:
      io.env.FACTORY_LANDING === 'window' || windowWaitsOn(io.env.FACTORY_LANDING_TOP ?? '') ? 'window' : undefined,
    // a lapsed lease is taken back where the step runs, not on the mini
    runningOn:
      runningRemote && remoteHost !== null && remoteSlot !== null ? { host: remoteHost, slot: remoteSlot } : undefined,
  })
  // the grant as the server sent it, and the parts it allows: what a part of this call is handed
  let grantedAnswer: unknown
  let split = 1
  // a part starts with the place its parent took for it
  let handed = part?.answer
  const ask = async (): Promise<Asked> => {
    const answer =
      handed === undefined
        ? await send({ ...endpoint, method: 'PUT', path, body: slotBody(), token })
        : { reached: true as const, status: 200, json: handed }
    handed = undefined
    if (!answer.reached) return { kind: 'outage', why: answer.reason, away: true }
    if (answer.status >= 500) return { kind: 'outage', why: `the server answered ${answer.status}`, away: true }
    if (answer.status === 401 || answer.status === 403) {
      return {
        kind: 'outage',
        away: false,
        why: endpoint.unix
          ? `the server refused the call over the socket (${answer.status})`
          : `the server refused the token (${answer.status}): set FACTORY_TOKEN${failure ? ` (${failure})` : ''}`,
      }
    }
    const parsed = Slot.safeParse(answer.json)
    if (!parsed.success)
      return {
        kind: 'outage',
        why: `the server answered ${answer.status} with a body this CLI does not know`,
        away: false,
      }
    if (relayable && parsed.data.relay) return { kind: 'relay', why: parsed.data.why ?? 'another step host has room' }
    if (offMini && parsed.data.never) return { kind: 'never', why: parsed.data.why ?? 'no step host would take it' }
    // a server that does not know the flag grants the mini: nothing runs there
    if (offMini && parsed.data.granted && parsed.data.host === 'mini')
      return { kind: 'never', why: 'the server granted the mini' }
    // no waiting for a second host: where none takes the step at once, the mini confirms, and the caller stays in its line
    // a server that keeps the mini's places for the steps only it can run says so: the confirm then waits for that host
    if (seekingHost && parsed.data.kind?.split(';')[0] !== 'host') {
      seekingHost = false
      if (!parsed.data.granted) miniOnly = true
    }
    if (parsed.data.granted && grantedRunMs === undefined) {
      grantedRunMs = parsed.data.runMs
      grantedAnswer = answer.json
      split = parsed.data.split ?? 1
    }
    if (parsed.data.granted) grantedHost = parsed.data.host
    if (parsed.data.granted && !runningRemote && !meter) {
      const away = parsed.data.host !== 'mini'
      remoteGrant = away ? parsed.data.remote : null
      remoteSlot = away ? parsed.data.slot : null
      remoteHost = away ? parsed.data.host : null
    }
    return { kind: 'slot', slot: parsed.data }
  }

  /** Up to `split` places for the parts: the one held, then each further one the server grants at once. */
  const placesOf = async (): Promise<{ id: string; answer: unknown }[]> => {
    const places = [{ id, answer: grantedAnswer }]
    const halted = (): boolean => stopped !== undefined
    while (places.length < split && !halted()) {
      const more = newId()
      const morePath = `/slots/${encodeURIComponent(more)}`
      const answer = await send({ ...endpoint, method: 'PUT', path: morePath, body: slotBody(), token })
      const parsed = answer.reached ? Slot.safeParse(answer.json) : undefined
      const granted = parsed?.success === true && parsed.data.granted && !(offMini && parsed.data.host === 'mini')
      if (!answer.reached || !granted) {
        // no waiting for a further place: the line it just joined is left
        await send({ ...endpoint, method: 'DELETE', path: morePath, token })
        break
      }
      places.push({ id: more, answer: answer.json })
    }
    return places
  }

  let engaged = false
  let child: ReturnType<typeof Bun.spawn> | undefined
  // ends a run in a warm box, which no process of ours carries
  let stopBox: (() => void) | undefined
  let stopped: NodeJS.Signals | undefined
  const release = async (): Promise<void> => {
    if (!engaged) return
    engaged = false
    await send({ ...endpoint, method: 'DELETE', path, token })
  }
  // A signal while waiting leaves the line; while the command runs it is passed on to the command (from the terminal it
  // reaches the command as well, and a command that is told twice still ends), and the slot goes back when it has ended.
  const onSignal = (signal: NodeJS.Signals) => {
    stopped = signal
    if (!commandOver) cutShort = true
    if (child) signalGroup(child, signal)
    stopBox?.()
  }
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.on(signal, onSignal)
  // another part of this call was red: this one stops, and its row is no failed run
  let cancelled = false
  // the command has ended: what it ended with is this part's own, and a late signal changes nothing
  let commandOver = false
  // the caller's signal found the command still running: a non-zero end of it judged nothing
  let cutShort = false
  // the parent says it once: kept even where the finished run keeps its own end, so no further command is started
  let siblingRed = false
  const onSiblingRed = (): void => {
    siblingRed = true
    // the caller's own signal is already ending it: that row is a stopped one, with its minutes read as such
    if (stopped !== undefined) return
    if (commandOver || (child !== undefined && (child.exitCode !== null || child.signalCode !== null))) return
    cancelled = true
    input.onCancelled?.()
    onSignal('SIGTERM')
  }
  if (part !== undefined) process.on(SIBLING_RED, onSiblingRed)

  // The host-local slots of an outage: held (a lock file naming this pid) until this process is done, whatever ends it.
  const local = localSlots(io.env, APPLE_STEP.test(name))
  const lane = quickSlot(io.env)
  const askedAt = Date.now()
  // when the caller last joined the line (again after a run off the mini), and whether this run confirms a red off it
  let lineSince = askedAt
  let confirming: { host: StepHost; red: RedOnHost } | null = null
  // the next request asks another step host to confirm that red; answered without a grant, the mini confirms
  let seekingHost = false
  // the command could not start off the mini: the run on the mini records that, and no disagreement
  let placementFault = false
  // that fault was a step host's full disk
  let diskFull = false

  /**
   * The granted step on a step host: the lease renewed while it runs, the run limit and a signal end the ssh session that
   * carries it (the host then removes the container), the cost reported with its host. `lost`: the host failed it before or
   * instead of the step, and the caller goes back to the line, where any other host may take it. `home`: it cannot travel
   * at all; `fault`: the command could not start there; `confirm`: the step was red there (what it failed on is `confirm`),
   * and a red off the mini is not yet a red. With `confirms` this run is that red's second host: red again is the answer
   * (`exit`), green is `disputed` and the mini judges between the two.
   */
  const runAway = async (input: {
    host: StepHost
    grant: RemoteGrant
    cwd: string
    waitedMs: number
    confirms: { host: StepHost; red: RedOnHost } | null
  }): Promise<{ exit: number } | 'lost' | 'home' | 'fault' | 'disputed' | RedOnHost> => {
    const { confirms } = input
    const label = hostLabel(input.host)
    const root = await git(input.cwd, ['rev-parse', '--show-toplevel'])
    if (root === null) {
      io.err(`factory: the step is not in a git worktree, so it cannot travel to ${label}; it runs on the mini\n`)
      return 'home'
    }
    io.err(
      `factory: running "${name}" on ${label} (memory ceiling ${(input.grant.memoryMib / 1024).toFixed(1)} GiB${io.env.FACTORY_SLOT_MEMORY_MIB ? ', FACTORY_SLOT_MEMORY_MIB sets the mini ceiling only' : ''}, lowest CPU priority)\n`,
    )
    runningRemote = true
    const code = await codeOf(input.cwd)
    const junitDir = await mkdtemp(join(tmpdir(), 'factory-junit-')).catch(() => undefined)
    const limitMs = grantedRunMs ?? envLimit ?? DEFAULT_SLOT_RUN_MS
    let proc: ReturnType<typeof Bun.spawn> | undefined
    let limited = false
    const limitTimer = setTimeout(() => {
      limited = true
      io.err(
        `factory: the command ran past the test-slot run limit of ${describeLimit(limitMs)}; ended it on ${label}\n`,
      )
      if (proc) signalGroup(proc, 'SIGTERM')
      stopBox?.()
    }, limitMs)
    // one at a time, and the last is waited for: an answer after the run's end would take the slot again for a lease
    let renewing: Promise<unknown> | undefined
    const renew = setInterval(
      () => {
        renewing ??= ask().finally(() => (renewing = undefined))
      },
      Math.max(MIN_RENEW_MS, number(io.env.FACTORY_SLOT_RENEW_MS, DEFAULT_RENEW_MS)),
    )
    const startedAt = Date.now()
    // what a `>>` target held before: the output of a run whose result does not count is cut off it again
    const appendTo = redirect?.append && redirect.file !== null ? resolve(input.cwd, redirect.file) : null
    const heldBytes = appendTo === null ? 0 : (statSync(appendTo, { throwIfNoEntry: false })?.size ?? 0)
    let counted = false
    try {
      const result = await runStep({
        limitMs,
        stoppable: (stop) => {
          stopBox = stop
          if (stopped) stop()
        },
        id,
        grant: input.grant,
        installs,
        root,
        cwd: input.cwd,
        command: travelling,
        redirect,
        env: io.env,
        junitDir,
        err: (line) => io.err(line),
        finished: () => !limited && !stopped,
        spawned: (spawned) => {
          proc = spawned
          child = spawned
          if (stopped) signalGroup(spawned, stopped)
        },
      })
      commandOver = true
      const tests = junitDir === undefined ? [] : await collectJunit(junitDir)
      const full = !limited && !stopped && ranOutOfDisk(result)
      // a start counts however the run ended; a run the caller or the limit ended before it says nothing of the host. A
      // full disk is said here, not with a cost: `--off-mini` has no later run that would carry it
      if (full || result.started === true || (result.started === false && !limited && !stopped))
        await reportStart({
          endpoint,
          path,
          token,
          run: {
            host: input.host,
            cwd: input.cwd,
            ...(result.started === undefined ? {} : { started: result.started }),
            ...(full ? { diskFull: true } : {}),
            agoMs: result.startedAt === undefined ? 0 : Date.now() - result.startedAt,
            ...(result.startError === undefined ? {} : { error: result.startError }),
          },
        })
      if (full) {
        io.err(
          `factory: placement fault: ${label} had no disk left for "${name}" (exit ${result.exitCode}); it runs on the mini\n`,
        )
        diskFull = true
        return 'fault'
      }
      if (!limited && !stopped && couldNotStart({ ...result, tests })) {
        io.err(
          `factory: placement fault: "${name}" could not start on ${label} (exit ${result.exitCode})${offMini ? '' : "; back in the mini's line"}\n`,
        )
        return 'fault'
      }
      const noMemory = ranOutOfSpawnMemory(result)
      const noBrowser = browserNeverStarted({ ...result, tests })
      if ((result.hostFailed || noMemory || noBrowser) && !limited && !stopped) {
        // a step whose files the caller reads is not sent to another host: the mini writes them where they belong
        const stays = result.stayHome === true || (input.grant.returns ?? []).length > 0
        const why =
          result.why ??
          (noMemory
            ? 'a process could not be spawned for want of memory'
            : noBrowser
              ? 'its browser did not connect in time'
              : 'unknown')
        io.err(
          `factory: ${label} failed the step (${why}); ${stays ? 'nothing is copied back, it runs on the mini' : 'back in the line'}\n`,
        )
        return stays ? 'home' : 'lost'
      }
      // `--off-mini` confirms no red, so one for a dependency the host did not get goes to another host here; with none left
      // the call ends 75 and the caller runs the step itself
      if (offMini && lacksDependency(result) && result.exitCode !== 0 && !limited && !stopped) {
        io.err(`factory: ${label} did not get a dependency of the step (exit ${result.exitCode}); back in the line\n`)
        return 'lost'
      }
      const exitCode = limited ? EX_RUN_LIMIT : result.exitCode
      if (exitCode === 137 && !stopped)
        io.err(`factory: the step reached its memory ceiling of ${input.grant.memoryMib} MiB on ${label} (exit 137)\n`)
      // a learned step that wrote files off the mini is not proven by that run: the mini runs it again
      const unproven = exitCode === 0 && input.grant.learned === true && (result.wrote ?? []).length > 0
      // a green second host settles nothing until the mini has judged: it answers no later call
      const disputed = confirms !== null && exitCode === 0
      const proved = unproven || disputed ? {} : await provedBy(result.tree)
      const hostsRed = looksLikeHostsRed({ ...result, exitCode })
      // the grant's word that a red here is the answer; a limit's kill, a stop and the host's own fault are no red of the step
      const trusted =
        confirms === null &&
        exitCode !== 0 &&
        input.grant.redCounts === true &&
        !forceConfirm &&
        (!offMini || relayed) &&
        !limited &&
        !stopped &&
        result.refused !== true &&
        !hostsRed
      const wrote = result.wrote ?? []
      // the redirect's file is written here, and again by a run on the mini: like what a step returns, it is no code
      const written = redirect?.file == null ? null : relative(root, resolve(input.cwd, redirect.file))
      const log = written === null || written.startsWith('..') ? [] : [written]
      const stepTree = result.codeTree === undefined ? result.tree : result.codeTree
      const ranOn = {
        tree:
          stepTree === null || log.length === 0
            ? stepTree
            : await treeWithout({ root, tree: stepTree, paths: log, env: io.env }),
        carry: input.grant.carry,
        returns: [...(input.grant.returns ?? []), ...log],
      }
      const redNow = () =>
        redOf({
          tests,
          output: result.output,
          failedFiles: result.failedFiles,
          learned: input.grant.learned === true,
          network: input.grant.network,
        })
      // what a second host cannot answer for: files a learned step wrote (no host returns them), files a box run brought
      // back (the worktree is another tree now) and a missing network
      const miniOnlyRed =
        (input.grant.learned === true && wrote.length > 0) ||
        (result.copied ?? []).length > 0 ||
        (!input.grant.network && offlineLine(result.output) !== null)
      // red on a second host, and no fault of that host: the first red is confirmed
      const confirmed = confirms !== null && exitCode !== 0 && !limited && !stopped && !hostsRed && !miniOnlyRed
      // the record a trusted red is read from, like a red run on the mini: only on the tree the first red ran on
      const agreed = confirmed && confirms.red.judged && ranOn.tree !== null && ranOn.tree === confirms.red.tree
      const cut = cutShort && !cancelled && !limited && exitCode !== 0
      await reportCost({
        endpoint,
        path,
        token,
        cost: {
          name: recordedName,
          make,
          cwd: input.cwd,
          // a kill at the ceiling samples below it: the ceiling is what the step is known to reach, so the next one is larger
          peakRssMib:
            !limited && !stopped && (result.oomKilled === true || exitCode === 137)
              ? Math.max(result.peakRssMib ?? 0, input.grant.memoryMib)
              : result.peakRssMib,
          cpuSeconds: result.cpuSeconds,
          durationMs: Date.now() - startedAt,
          waitMs: input.waitedMs + (part?.waitedMs ?? 0),
          exitCode: cancelled || cut ? null : exitCode,
          ...(cut ? { stopped: true } : {}),
          host: input.host,
          ...(part === undefined ? {} : { call: part.call }),
          ...(trusted ? { redTrusted: true } : {}),
          ...(agreed ? { disagreed: false, disagreedWith: confirms.host } : {}),
          ...(result.tree === null ? {} : { tree: result.tree }),
          ...proved,
          ...(result.phases === undefined ? {} : { phases: result.phases }),
          ...code,
          ...(tests.length === 0 ? {} : { tests }),
        },
      })
      counted = true
      if (stopped) return { exit: 128 + (constants.signals[stopped] ?? 1) }
      // too much to return is the step's own failure: no other run would return less
      if (result.refused === true) return { exit: exitCode }
      // green, but a host returns no file: what a step the project did not declare remote wrote there is not on the mini
      if (exitCode === 0 && input.grant.learned === true && wrote.length > 0) {
        io.err(
          `factory: "${name}" wrote ${wrote.slice(0, 3).join(', ')}${wrote.length > 3 ? ', …' : ''} on ${label}, and a step host returns no file; running it again on the mini\n`,
        )
        counted = false
        return {
          confirm: { tests: [], tail: `wrote files off the mini: ${wrote.join(', ')}`.slice(0, 8000), wrote },
          judged: false,
          ...ranOn,
          elsewhere: false,
        }
      }
      if (disputed) {
        io.err(
          `factory: "${name}" was green on ${label} and red on ${hostLabel(confirms.host)}; ${relayed ? 'neither is the answer' : 'running it again on the mini, which judges'}\n`,
        )
        counted = false
        return 'disputed'
      }
      if (exitCode === 0) return { exit: 0 }
      if (confirmed) {
        io.err(
          `factory: "${name}" was red on ${label} too (exit ${exitCode}): the red of ${hostLabel(confirms.host)} is confirmed\n`,
        )
        return { exit: exitCode }
      }
      // nothing confirms it on the mini: a limit's kill is no judgement, and a red is the answer unless it is relayed
      if (offMini && (limited || exitCode === 137 || result.oomKilled === true)) return { exit: EX_TEMPFAIL }
      if (offMini && !relayed) return { exit: exitCode }
      // no run on the mini would confirm it, and no second host is waited for: the red stands
      // only a red that judged the code stands: a limit, a memory kill, the host's fault and what only the mini answers do not
      const judged = !limited && !stopped && exitCode !== 137 && result.oomKilled !== true && !hostsRed && !miniOnlyRed
      if (switchedOff && !forceConfirm && judged) {
        io.err(
          `factory: "${name}" was red on ${label} (exit ${exitCode}); test steps are off the mini, so this red is the answer (--confirm runs it again)\n`,
        )
        return { exit: exitCode }
      }
      if (trusted) {
        io.err(
          `factory: "${name}" was red on ${label} (exit ${exitCode}); the last ${TRUST_AGREEMENTS} judged reds of this step there were confirmed by a second run, so this red is the answer and is not run again (--confirm or FACTORY_SLOT_CONFIRM=1 runs it again)\n`,
        )
        return { exit: exitCode }
      }
      const red = redNow()
      const seeks = confirms === null && !forceConfirm && !miniOnlyRed
      const next = relayed
        ? seeks
          ? '; running it again on another step host to confirm'
          : ''
        : `; running it again ${seeks ? 'on another step host, else on the mini,' : 'on the mini'} to confirm`
      io.err(
        red.offline === undefined
          ? `factory: "${name}" was red on ${label} (exit ${exitCode})${next}\n`
          : `factory: "${name}" needs the network, which a step on ${label} gets only with needs: [network] and remote: true${relayed ? '' : '; running it again on the mini'}\n`,
      )
      counted = false
      return {
        // files copied back changed the worktree a confirm on the mini runs on: its green says nothing of this red
        judged: !hostsRed && (result.copied ?? []).length === 0,
        confirm: {
          ...red,
          // the factory's own image judged it: the next revision of it lifts what this red holds
          ...(input.grant.dockerfile === null && input.grant.native !== true
            ? { imageRevision: STEP_IMAGE_REVISION }
            : {}),
        },
        ...ranOn,
        elsewhere: !miniOnlyRed,
      }
    } finally {
      if (!counted && appendTo !== null && existsSync(appendTo)) truncateSync(appendTo, heldBytes)
      clearTimeout(limitTimer)
      clearInterval(renew)
      child = undefined
      stopBox = undefined
      await renewing
      runningRemote = false
      if (junitDir !== undefined) await rm(junitDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  // Where the command leaves its JUnit files (the repos' check targets write them there: docs/project.md "Check tiers").
  let junitDir: string | undefined
  // Where the slot calls under this run's command note their waits; the outermost holder's folder, when there is one above.
  let ownWaits: string | undefined
  try {
    const line = async () => {
      if (quick) {
        const got = await acquireQuick({
          take: lane.take,
          io,
          waitMs,
          pollMs,
          open,
          stopped: () => stopped !== undefined,
        })
        return got === 'taken' ? 'quick' : got
      }
      return acquire({
        ask,
        offMini,
        io,
        // a whole wait from when the caller (re)joined the line: a run off the mini is not a wait
        waitMs: Math.max(0, waitMs - (Date.now() - lineSince)),
        pollMs,
        open: open && !offMini,
        restartWaitMs: restartPatience(io.env, () => undefined).limitMs,
        takeLocal: local.take,
        engage: () => {
          engaged = true
        },
        stopped: () => stopped !== undefined,
      })
    }
    // a wait in the line under another slot run's command does not count against that run's limit
    const take = async (): Promise<Awaited<ReturnType<typeof line>>> => {
      const waited = above === null ? undefined : noteWait({ dir: above.waits, warn: (line) => io.err(line) })
      try {
        return await line()
      } finally {
        waited?.()
      }
    }
    let outcome = await take()
    if (outcome === 'relay' && relayable && away) {
      await release()
      // the relay is a wait a signal ends, as it is for every other step sent to the mini
      for (const signal of signals) process.off(signal, onSignal)
      const ran = await remoteStepVerb(
        { command: input.command, name, again: input.again, confirm: forceConfirm },
        away,
        io,
        cwd,
        relayable,
      )
      for (const signal of signals) process.on(signal, onSignal)
      if (ran !== null && ran !== EX_TEMPFAIL) return ran
      io.err(`factory: no step host judged "${name}" for this call; back in the line of this host\n`)
      // asked once: from here it waits and runs as any step of this lead
      relayable = null
      lineSince = Date.now()
      outcome = await take()
    }
    // a redirect of the whole command would have every part write the same file: such a step runs whole
    if (outcome === 'granted' && part === undefined && split > 1 && redirect === null && kept === null && !installs) {
      const places = await placesOf()
      // a single place: the step runs whole in it
      if (places.length > 1) {
        // each part now holds its own place and gives it back
        engaged = false
        const code = await runParts({
          name,
          places,
          flags: [
            ...(input.again ? ['--again'] : []),
            ...(input.confirm ? ['--confirm'] : []),
            ...(offMini ? ['--off-mini'] : []),
            ...(relayed ? ['--relayed'] : []),
            ...(input.mac ? ['--mac'] : []),
          ],
          command,
          waitedMs: Date.now() - lineSince,
          env: io.env,
          err: (line) => io.err(line),
          stoppable: (stop) => {
            stopBox = () => stop(stopped ?? 'SIGTERM')
            if (stopped) stop(stopped)
          },
        })
        // a part that never came to give its place back
        await Promise.all(
          places.map((place) =>
            send({ ...endpoint, method: 'DELETE', path: `/slots/${encodeURIComponent(place.id)}`, token }),
          ),
        )
        return stopped ? 128 + (constants.signals[stopped] ?? 1) : code
      }
    }
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- cwd is a const; the loop tests it only to narrow the type for runAway
    while (outcome === 'granted' && remoteGrant !== null && remoteHost !== null && cwd !== undefined) {
      const host: StepHost = remoteHost
      const grant: RemoteGrant = remoteGrant
      // from when the caller (re)joined the line: a run lost on an earlier host was no wait
      const firstRed = confirming
      const ran = await runAway({
        host,
        grant,
        cwd,
        waitedMs: Date.now() - lineSince,
        confirms: firstRed,
      })
      if (typeof ran === 'object' && 'exit' in ran) {
        io.err(`factory: "${name}" ended on ${hostName(host)} (exit ${ran.exit})\n`)
        return ran.exit
      }
      const red = typeof ran === 'object' ? ran : null
      // the one run off the mini a relayed step's first red gets: on a second step host
      const seeksSecond = firstRed === null && red?.elsewhere === true && !forceConfirm
      // a host that could not take or start it leaves no proof; a lost host is one another may still make up for
      if (offMini && ran !== 'lost' && !(relayed && seeksSecond)) {
        // the factory's image has no Docker and no browser
        const factoryImage = ran === 'fault' && !diskFull && grant.dockerfile === null && grant.native !== true
        await release()
        if (relayed && firstRed !== null) return notOffMini(unconfirmedRelayedWhy(firstRed.host, firstRed.red))
        if (relayed && red !== null) return notOffMini(unconfirmedRelayedWhy(host, red))
        const calls = factoryImage ? ownImageCalls(repoRoot ?? cwd) : []
        const hint =
          calls.length === 0
            ? ''
            : `. It ran in the factory's image, which has no Docker. Call the step that has the repo's own image, as factory slot run --off-mini -- <call>: ${calls.join(' | ')}`
        return notOffMini(`${hostName(host)} could not run it${hint}`)
      }
      if (ran !== 'home') io.err(`factory: "${name}" left ${hostName(host)}; back in the line\n`)
      // Back to the line at its old place (`notOn`); the wait counted for the next run starts again here. A first red may
      // be confirmed by another step host; whatever that second host does short of red again, the mini judges.
      if (firstRed === null) confirming = red === null ? null : { host, red }
      seekingHost = seeksSecond
      placementFault = ran === 'fault' && (firstRed === null || diskFull)
      miniOnly = !seekingHost && (firstRed !== null || ran !== 'lost')
      offWhy =
        confirming !== null
          ? `back on the mini after a red on ${hostLabel(confirming.host)}`
          : ran === 'fault'
            ? `back on the mini after a placement fault on ${hostLabel(host)}`
            : `back on the mini after ${hostLabel(host)} could not take the step`
      remoteGrant = null
      remoteHost = null
      grantedRunMs = undefined
      notOn.push(host)
      lineSince = Date.now()
      // back in the line: the next run is a command of its own, none after another part was red
      if (siblingRed) {
        input.onCancelled?.()
        return 0
      }
      commandOver = false
      outcome = await take()
    }
    if (typeof outcome === 'number') {
      if (confirming !== null && relayed) return notOffMini(unconfirmedRelayedWhy(confirming.host, confirming.red))
      if (confirming !== null) io.err(unconfirmedLine({ name, ...confirming, exitCode: outcome }))
      return outcome
    }
    // nothing below runs the command on this host
    if (offMini) return stopped ? 128 + (constants.signals[stopped] ?? 1) : notOffMini('no step host took it')
    if (typeof outcome === 'object') {
      io.err(
        outcome.onHost
          ? `factory: no test slot (${outcome.outage}); running under one of the ${local.count} host-local slots\n`
          : `factory: no test slot (${outcome.outage}); running without one\n`,
      )
    }
    const holding = outcome === 'granted'
    const quickHeld = outcome === 'quick'
    // a run whose cost is measured and recorded; only a server's slot is also renewed
    const measured = holding || quickHeld
    const localHeld = typeof outcome === 'object' && outcome.onHost
    // a lead's own grant reads as one on the mini, and its command runs here
    const ranOn = holding ? (away ? 'this lead host' : hostName(grantedHost)) : 'this machine'
    const waitedMs = Date.now() - lineSince
    if (!holding) await release()
    if (stopped) return 128 + (constants.signals[stopped] ?? 1)

    let code: Awaited<ReturnType<typeof codeOf>> = {}
    // the tree a confirm run starts on: its red is a disagreement only if this run saw that same tree (see the cost below)
    let startTree: string | null = null
    // the tree the run is recorded on, read before the command (a step writes files)
    let ranTree: string | null = null
    if (measured) {
      code = await codeOf(cwd)
      ranTree = await treeNowOf()
      if (confirming !== null) startTree = await treeOf(cwd, confirming.red.carry, confirming.red.returns, io.env)
      junitDir = await mkdtemp(join(tmpdir(), 'factory-junit-')).catch(() => undefined)
    }
    // a signal (the caller's, or another part's red) during the reads above found no command to reach: none is started
    if (stopped) return 128 + (constants.signals[stopped] ?? 1)
    let holder: Holder | undefined
    if (holding || localHeld) {
      let waits = above?.waits
      if (waits === undefined) {
        try {
          waits = ownWaits = await mkdtemp(join(tmpdir(), 'factory-waits-'))
        } catch (error) {
          io.err(`factory: no folder for nested waits (${String(error)}); the command runs without them\n`)
        }
      }
      if (waits !== undefined) {
        // a step between two Apple steps passes the class's turn on
        const turn = above?.turn ?? (APPLE_STEP.test(name) ? turnOf(waits) : undefined)
        holder = { pid: process.pid, waits, ...(turn === undefined ? {} : { turn }), ...(holding ? { id } : {}) }
      }
    }
    io.err(`factory: "${name}" runs on ${ranOn}\n`)
    try {
      child = Bun.spawn([program, ...args], {
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
        // A host-local slot is a slot too: the steps below the command (a `make check` runs several) do not queue again.
        env: slotEnv(
          measured || localHeld
            ? {
                ...io.env,
                FACTORY_SLOT_ACTIVE: '1',
                ...wrappedMake(program, args, io.env),
                ...(junitDir === undefined ? {} : { FACTORY_JUNIT_DIR: junitDir }),
                ...(holder === undefined ? {} : { [HOLDER_ENV]: JSON.stringify(holder) }),
              }
            : io.env,
        ),
        detached: true,
      })
    } catch (error) {
      io.err(`factory: "${name}" ended on ${ranOn} (exit 127)\n`)
      io.err(`factory: cannot run ${program}: ${error instanceof Error ? error.message : String(error)}\n`)
      return 127
    }
    const startedAt = Date.now()
    const proc = child
    // Past a limit the whole process tree gets SIGTERM, and SIGKILL if any of it is left after the grace. The first limit
    // reached is the one the caller is told: the run limit, or the footprint at the memory ceiling.
    let limited = false
    let overMib: number | undefined
    let killing: Promise<void> = Promise.resolve()
    const kill = (): void => {
      killing = stopCommand(proc, { graceMs, warn: (line) => io.err(line) }).then((survivors) => {
        if (survivors.length === 0) return
        io.err(
          `factory: ${survivors.length} process(es) of "${name}" survived SIGKILL (pid ${survivors.join(', ')}); the slot is given back anyway\n`,
        )
      })
    }
    // Measured at once and then every few seconds, so even a short command has a size; a failed `ps` adds no sample,
    // and the ceiling is then read over the tree as last listed.
    // Every command is held to the ceiling, one without a server's slot too; only a measured run keeps its sizes.
    const tree = measured ? treeMeter(proc.pid) : undefined
    meter = tree
    const footprint = footprintReader()
    const pidsOf = lastTree(proc.pid)
    let measuring: Promise<void> = Promise.resolve()
    const measure = () => {
      measuring = measuring.then(async () => {
        const rows = await readProcesses()
        if (rows) tree?.sample(rows)
        if (footprint === null || limited || overMib !== undefined) return
        const mib = footprintMibOf(pidsOf(rows), footprint)
        if (mib <= ceilingMib) return
        overMib = mib
        io.err(
          `factory: "${name}" holds ${mib} MiB of memory (footprint), past the test-slot ceiling of ${ceilingMib} MiB; killing its process tree\n`,
        )
        kill()
      })
    }
    let measureTimer: ReturnType<typeof setInterval> | undefined
    if (measured || footprint !== null) {
      measure()
      measureTimer = setInterval(measure, MEASURE_MS)
    }
    // The lease is renewed while the command runs. A lease that lapsed (the server was out of reach for longer than it
    // lasts) is taken back by the renewal; an answer of "wait" is only a server that does not know `holding`: said once,
    // and the line is left.
    let renewing: Promise<void> = Promise.resolve()
    let ended = false
    let warned = false
    let renewalPending = false
    const renew = holding
      ? setInterval(
          () => {
            if (ended || warned || renewalPending) return
            renewalPending = true
            renewing = renewing.then(async () => {
              const answer = await ask()
              renewalPending = false
              if (ended || warned || answer.kind !== 'slot' || answer.slot.granted) return
              warned = true
              io.err('factory: the test slot lease lapsed while the command ran; it runs on without a slot\n')
              await release()
            })
          },
          Math.max(MIN_RENEW_MS, number(io.env.FACTORY_SLOT_RENEW_MS, DEFAULT_RENEW_MS)),
        )
      : undefined
    const limitMs = quickHeld ? quickLimitMs(envLimit) : (grantedRunMs ?? envLimit ?? DEFAULT_SLOT_RUN_MS)
    // the run limit leaves out the time a nested slot call stood in the line: it is re-armed by what it waited
    let limitTimer: ReturnType<typeof setTimeout>
    const expire = (): void => {
      if (overMib !== undefined) return
      const now = Date.now()
      const nested = holder === undefined ? { ms: 0 } : queuedMs({ dir: holder.waits, since: startedAt, now })
      if ('unread' in nested) io.err(`factory: the nested waits cannot be read (${nested.unread}); none is left out\n`)
      const left = startedAt + limitMs + ('ms' in nested ? nested.ms : 0) - now
      if (left > 0) {
        limitTimer = setTimeout(expire, left)
        return
      }
      limited = true
      io.err(
        quickHeld
          ? `factory: the command ran past the quick lane's limit of ${describeLimit(limitMs)}; killed its process tree\n`
          : `factory: the command ran past the test-slot run limit of ${describeLimit(limitMs)} (FACTORY_SLOT_RUN_MS, or slots.run in project.yaml); killed its process tree\n`,
      )
      kill()
    }
    limitTimer = setTimeout(expire, limitMs)
    try {
      await child.exited
      commandOver = true
      await killing
    } finally {
      clearTimeout(limitTimer)
      ended = true
      if (renew) clearInterval(renew)
      if (measureTimer) clearInterval(measureTimer)
      // An answer still on its way would put the holder back after the slot is given up.
      await renewing
      await measuring
    }
    const exitCode = overMib !== undefined ? EX_MEMORY_LIMIT : limited ? EX_RUN_LIMIT : exitCodeOf(child)
    // before any explanation below, which stays the last line a caller reads
    io.err(`factory: "${name}" ended on ${ranOn} (exit ${exitCode})\n`)
    // The kill's own errors ("Browser closed" on the test that was running) end the log; the cause is repeated last.
    if (limited) {
      io.err(
        quickHeld
          ? `factory: slot timeout, not a test failure: "${name}" is not a quick run (stopped after ${describeLimit(limitMs)}, exit 124); run it without --quick\n`
          : `factory: slot timeout, not a test failure: "${name}" was stopped after ${describeLimit(limitMs)} and exits 124; a repo whose gate runs longer sets slots.run in project.yaml (at most 6h)\n`,
      )
    }
    // a red off the mini that this run overrules: its own output ends in `make: *** Error`, so the exit 0 is said last
    if (exitCode === 0 && confirming !== null && confirming.red.confirm.wrote === undefined) {
      io.err(overruledLine({ name, ...confirming, ranOn }))
    }
    if (overMib !== undefined) {
      io.err(
        `factory: slot memory ceiling, not the run limit: "${name}" was stopped at ${overMib} MiB (ceiling ${ceilingMib} MiB) and exits ${EX_MEMORY_LIMIT}; look for what grows in the step, or set FACTORY_SLOT_MEMORY_MIB for one that needs more\n`,
      )
    }
    if (measured && meter) {
      const tests = junitDir === undefined ? [] : await collectJunit(junitDir)
      // a confirm run counts only on the tree its red ran on: the same before it starts and after it ends
      // (a run that wrote files changes the tree itself: it counts on the tree it started on)
      const sameTree =
        confirming !== null &&
        startTree !== null &&
        startTree === confirming.red.tree &&
        (confirming.red.confirm.wrote !== undefined ||
          (await treeOf(cwd, confirming.red.carry, confirming.red.returns, io.env)) === startTree)
          ? confirming
          : null
      const confirmed = exitCode === 0 ? sameTree : null
      // red on the mini too: the record that lets a later red of this step there be the answer
      const agreed = exitCode !== 0 && !limited && overMib === undefined && !stopped && sameTree?.red.judged === true
      const proved = await provedBy(ranTree)
      const cut = cutShort && !cancelled && !limited && overMib === undefined && exitCode !== 0
      await reportCost({
        endpoint,
        path,
        token,
        cost: {
          name: recordedName,
          make,
          ...(cwd === undefined ? {} : { cwd }),
          ...(quickHeld ? { quick: true } : {}),
          ...(part === undefined ? {} : { call: part.call }),
          peakRssMib: meter.peakRssMib,
          cpuSeconds: cpuOfRun(meter.cpuSeconds, child?.resourceUsage()),
          durationMs: Date.now() - startedAt,
          waitMs: waitedMs + (part?.waitedMs ?? 0),
          exitCode: cancelled || cut ? null : exitCode,
          ...(cut ? { stopped: true } : {}),
          // red off the mini, green here: the step loses its place on that host for a while
          ...(confirmed === null
            ? {}
            : { disagreed: true, disagreement: confirmed.red.confirm, disagreedWith: confirmed.host }),
          ...(agreed && sameTree !== null ? { disagreed: false, disagreedWith: sameTree.host } : {}),
          ...(placementFault ? { placementFault } : {}),
          ...code,
          ...proved,
          ...(tests.length === 0 ? {} : { tests }),
        },
      })
    }
    return exitCode
  } finally {
    for (const signal of signals) process.off(signal, onSignal)
    if (junitDir !== undefined) await rm(junitDir, { recursive: true, force: true }).catch(() => undefined)
    if (ownWaits !== undefined) await rm(ownWaits, { recursive: true, force: true }).catch(() => undefined)
    local.release()
    lane.release()
    await release()
    // to the end: without it a sibling red would kill a finished part and take its exit code with it
    process.off(SIBLING_RED, onSiblingRed)
  }
}

/** `slot run [--quick | --off-mini] [--mac] [--again] [--confirm] [--name <label>] -- <cmd> [args…]`: the words after `slot`, split at the first `--`. */
export async function slotVerb(words: readonly string[], io: Io): Promise<number> {
  if (words[0] === 'home') return slotHomeVerb(words.slice(1), io)
  // Called from a git hook, the checks run here would inherit the hook's repo: git sets it for hooks, and it wins over
  // `git -C` and the working directory, so a test's scratch repo commits into the checkout that is being pushed.
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, [PART_ENV]: told, ...env } = io.env
  const part = partOf(told)
  if (part !== undefined) env.FACTORY_STEP_SHARD = `${part.index}/${part.total}`
  // a part ended for another's red is no red of its own: the call's exit code is read from the parts that ran out
  let cancelled = false
  const code = await slotRun({ ...slotArgs(words), part, onCancelled: () => (cancelled = true) }, { ...io, env })
  return cancelled ? ENDED_FOR_SIBLING : code
}

/** The flags and command of `slot run`, from the words after `slot`; an unknown one is a usage error. */
export function slotArgs(words: readonly string[]): {
  name?: string
  quick: boolean
  again: boolean
  confirm: boolean
  offMini: boolean
  relayed: boolean
  mac: boolean
  command: string[]
} {
  const [verb, ...rest] = words
  if (verb !== 'run') throw usage(SLOT_USAGE)
  const split = rest.indexOf('--')
  const options = split === -1 ? rest : rest.slice(0, split)
  const command = split === -1 ? [] : rest.slice(split + 1)
  let name: string | undefined
  let quick = false
  let again = false
  let confirm = false
  let offMini = false
  let relayed = false
  let mac = false
  for (let i = 0; i < options.length; i++) {
    const word = options[i]
    if (word === '--quick') quick = true
    else if (word === '--again') again = true
    else if (word === '--confirm') confirm = true
    else if (word === '--off-mini') offMini = true
    else if (word === '--relayed') relayed = true
    else if (word === '--mac') mac = true
    else if (word === '--name' && options[i + 1] !== undefined) name = options[++i]
    else if (word?.startsWith('--name=')) name = word.slice('--name='.length)
    else throw usage(`slot run: unknown argument ${word}`, SLOT_USAGE)
  }
  if (quick && offMini) throw usage('slot run: --quick runs on this host, --off-mini never does', SLOT_USAGE)
  if (relayed && !offMini) throw usage('slot run: --relayed goes with --off-mini', SLOT_USAGE)
  if (mac && offMini) throw usage('slot run: --mac runs on this host, --off-mini never does', SLOT_USAGE)
  return { ...(name === undefined ? {} : { name }), quick, again, confirm, offMini, relayed, mac, command }
}
