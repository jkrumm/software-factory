/**
 * The mini's link to one lead host (`kernel/host-link.ts`): an ssh ControlMaster on its own control path, never the CLI's
 * (`/tmp/factory-ssh-%C`, `apps/cli/src/remote-step.ts`). It reconnects with a backoff, and after each connect opens every
 * wanted forward again, its stale socket file on the host removed first. A master an earlier server process left on the
 * same control path is closed before the first connect. While `cut` answers true (`make host-drill`) there is no master.
 */
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { offMuxEdge } from '@software-factory/contract'
import type { HostCopyDirection, HostLink, HostRun } from '../../kernel/host-link.ts'
import type { Clock } from '../../kernel/clock.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { helperEnv } from '../intake/process.ts'
import { CannotExecute, type ProcessOutcome, runProcess } from '../process.ts'

/** The most a unix socket path takes here; macOS holds 104 bytes with the closing one. */
const UNIX_PATH_MAX_BYTES = 100
const BACKOFF_FIRST_MS = 1_000
const BACKOFF_MAX_MS = 60_000
/** The master is asked this often; up means it answered within `ANSWERED_WITHIN_MS`. */
const CHECK_EVERY_MS = 10_000
const ANSWERED_WITHIN_MS = 15_000
const CHECK_TIMEOUT_MS = 4_000
/** How long a new master has to answer its first check, and how often it is asked until then. */
const CONNECT_TIMEOUT_MS = 20_000
const CONNECT_POLL_MS = 200
const CONTROL_TIMEOUT_MS = 10_000
/** How long a master has to end by itself before it is killed. */
const EXIT_GRACE_MS = 2_000
/** How often a cut link looks whether it is still cut. */
const CUT_LOOK_MS = 1_000

const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5']
/** A host that drops without a word ends its master within three missed beats. */
const MASTER_OPTIONS = [
  ...SSH_OPTIONS,
  '-o',
  'ControlPersist=no',
  '-o',
  'ServerAliveInterval=5',
  '-o',
  'ServerAliveCountMax=3',
]

export interface SshHostLink extends HostLink {
  /** closes a stale master and keeps the link up until `close` */
  start(): void
  close(): Promise<void>
}

interface Forward {
  remoteSocket: string
  localSocket: string
}

/** The control path of a host's link: short, its own, and the same after a restart. `scope` sets two servers apart. */
export const controlPathOf = (scope: string, name: string, target: string): string =>
  `/tmp/factory-link-${createHash('sha256').update(`${scope}\0${name}\0${target}`).digest('hex').slice(0, 12)}`

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`
const lastLine = (text: string): string => text.trim().split('\n').at(-1) ?? ''

function tooLong(what: string, path: string): string | null {
  const bytes = Buffer.byteLength(path)
  return bytes > UNIX_PATH_MAX_BYTES
    ? `the ${what} socket path is ${bytes} bytes, over the ${UNIX_PATH_MAX_BYTES} a unix socket takes: ${path}`
    : null
}

/** A timer that ends early at the first of `others`. */
async function pause(ms: number, ...others: Promise<unknown>[]): Promise<void> {
  let timer: Timer | undefined
  const elapsed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([elapsed, ...others])
  clearTimeout(timer)
}

export function sshHostLink(input: {
  target: string
  controlPath: string
  clock: Clock
  /** the ssh program; a test's fake */
  ssh?: string
  /** waits the backoff before the next connect, ending early when the link closes */
  backoff?: (ms: number, closed: Promise<void>) => Promise<void>
  checkEveryMs?: number
  /** the drill's switch (`adapters/loops/stall-switch.ts`): while true the master is closed and none is opened */
  cut?: () => boolean
  /** up and down, and a forward that could not be opened */
  log?: (line: string) => void
}): Result<SshHostLink> {
  const { target, controlPath, clock } = input
  const refusedPath = tooLong('control', controlPath)
  if (refusedPath !== null) return err(portError('refused', refusedPath))
  const bin = input.ssh ?? 'ssh'
  const log = input.log ?? (() => {})
  const backoff = input.backoff ?? ((ms, closed) => pause(ms, closed))
  const checkEveryMs = input.checkEveryMs ?? CHECK_EVERY_MS
  const cut = input.cut ?? (() => false)

  let up = false
  let since = clock.now()
  let answeredAt = since.getTime()
  const setUp = (next: boolean): void => {
    if (next === up) return
    up = next
    since = clock.now()
    log(next ? 'the link is up' : 'the link is down')
  }
  const state = () => {
    const stale = answeredAt + ANSWERED_WITHIN_MS
    if (up && clock.now().getTime() > stale) return { up: false, since: new Date(stale) }
    return { up, since }
  }

  /** Every ssh and pipe of the link but the master: a process timeout, and a failed one is an expected case (a host off). */
  async function spawn(command: string[], timeoutMs: number): Promise<Result<ProcessOutcome>> {
    try {
      const done = await runProcess(command, timeoutMs, {
        env: helperEnv({ COPYFILE_DISABLE: '1' }),
        stderr: 'capture',
        expectedFailure: true,
        group: true,
      })
      if (done.timedOut) return err(portError('timeout', `no answer within ${timeoutMs} ms`))
      return ok(done)
    } catch (error) {
      if (!(error instanceof CannotExecute)) throw error
      return err(portError('refused', error.message))
    }
  }

  /** `ssh -O <command>` to the master; anything but exit 0 is an error. */
  async function control(command: string, args: string[] = [], timeoutMs = CONTROL_TIMEOUT_MS): Promise<Result<void>> {
    const done = await spawn([bin, '-S', controlPath, '-O', command, ...args, target], timeoutMs)
    if (!done.ok) return done
    if (done.value.exitCode === 0) return ok(undefined)
    return err(portError('refused', `ssh -O ${command} failed: ${lastLine(done.value.stderr)}`))
  }
  const answers = async (): Promise<boolean> => {
    const checked = await control('check', [], CHECK_TIMEOUT_MS)
    if (checked.ok) answeredAt = clock.now().getTime()
    return checked.ok
  }

  const overMaster = ['-S', controlPath, '-o', 'ControlMaster=no', ...SSH_OPTIONS]
  const down = () => err(portError('gone', 'the link is down'))

  async function run(argv: readonly string[], timeoutMs: number): Promise<Result<HostRun>> {
    if (!state().up) return down()
    const done = await spawn([bin, ...overMaster, target, '--', offMuxEdge(argv.map(quoted).join(' '))], timeoutMs)
    if (!done.ok) return done
    const { exitCode, stdout, stderr } = done.value
    // 255 is ssh's own failure
    if (exitCode === 255) return err(portError('gone', `ssh failed: ${lastLine(stderr)}`))
    return ok({ exit: exitCode, stdout, stderr })
  }

  async function copy(
    from: string,
    to: string,
    direction: HostCopyDirection,
    timeoutMs: number,
  ): Promise<Result<void>> {
    if (!state().up) return down()
    const toHost = direction === 'to_host'
    const remote = toHost
      ? `mkdir -p ${quoted(to)} && tar -C ${quoted(to)} -xf -`
      : `tar -C ${quoted(from)} --no-xattrs -cf - .`
    // $1 is the mini's directory, $2 the remote command, the rest the ssh in front of it
    const script = toHost
      ? 'set -o pipefail; dir=$1; remote=$2; shift 2; tar -C "$dir" --no-xattrs -cf - . | "$@" "$remote"'
      : 'set -o pipefail; dir=$1; remote=$2; shift 2; mkdir -p "$dir" && "$@" "$remote" | tar -C "$dir" -xf -'
    const ssh = [bin, ...overMaster, target, '--']
    const done = await spawn(['/bin/bash', '-c', script, 'bash', toHost ? from : to, remote, ...ssh], timeoutMs)
    if (!done.ok) return done
    if (done.value.exitCode === 0) return ok(undefined)
    return err(portError('refused', `copy failed: ${lastLine(done.value.stderr)}`))
  }

  const wanted = new Map<string, Forward>()
  const opened = new Set<string>()
  const complained = new Set<string>()
  let turn: Promise<unknown> = Promise.resolve()
  /** Forward changes run one after another, so a reconnect and a caller never open or drop the same one at once. */
  function inTurn<T>(act: () => Promise<T>): Promise<T> {
    const next = turn.then(act)
    turn = next.catch(() => {})
    return next
  }
  const specOf = (forward: Forward): string => `${forward.remoteSocket}:${forward.localSocket}`

  async function removeSocket(path: string): Promise<Result<void>> {
    const done = await run(['rm', '-f', path], CONTROL_TIMEOUT_MS)
    if (!done.ok) return done
    if (done.value.exit === 0) return ok(undefined)
    return err(portError('refused', `could not remove ${path} on the host: ${lastLine(done.value.stderr)}`))
  }
  async function open(key: string, forward: Forward): Promise<Result<void>> {
    const cleared = await removeSocket(forward.remoteSocket)
    if (!cleared.ok) return cleared
    const done = await control('forward', ['-R', specOf(forward)])
    if (done.ok) opened.add(key)
    return done
  }
  async function cancel(key: string, forward: Forward): Promise<Result<void>> {
    if (!opened.delete(key)) return ok(undefined)
    const done = await control('cancel', ['-R', specOf(forward)])
    if (!done.ok) return done
    return removeSocket(forward.remoteSocket)
  }
  const openWanted = () =>
    inTurn(async () => {
      for (const [key, forward] of wanted) {
        if (opened.has(key)) continue
        const done = await open(key, forward)
        if (done.ok) complained.delete(key)
        else if (!complained.has(key)) {
          complained.add(key)
          log(`forward ${key} did not open: ${done.error.detail}`)
        }
      }
    })

  const closing = new AbortController()
  const closed = new Promise<void>((resolve) => closing.signal.addEventListener('abort', () => resolve()))
  type Master = Bun.Subprocess<'ignore', 'ignore', 'ignore'>
  // a master a signal killed has no exit code
  const alive = (master: Master): boolean => master.exitCode === null && master.signalCode === null

  /** Ends the master on the control path, this process's or an earlier one's, and clears the path for the next. */
  async function end(master: Master | null): Promise<void> {
    await control('exit', [], CHECK_TIMEOUT_MS)
    if (master) {
      master.kill('SIGTERM')
      await pause(EXIT_GRACE_MS, master.exited)
      master.kill('SIGKILL')
      await master.exited
    }
    // ssh refuses to be a master over a socket file that is there
    await rm(controlPath, { force: true })
  }

  async function connect(): Promise<Master | null> {
    let master: Master
    try {
      master = Bun.spawn([bin, '-M', '-N', '-S', controlPath, ...MASTER_OPTIONS, target], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        env: helperEnv(),
      })
    } catch (error) {
      log(`ssh did not start: ${String(error)}`)
      return null
    }
    const deadline = performance.now() + CONNECT_TIMEOUT_MS
    while (alive(master) && !closing.signal.aborted && performance.now() < deadline) {
      if (await answers()) return master
      await pause(CONNECT_POLL_MS, master.exited, closed)
    }
    await end(master)
    return null
  }

  /** Holds a connected master until it dies, stops answering or the link closes. */
  async function hold(master: Master): Promise<void> {
    if (cut()) return end(master)
    setUp(true)
    while (!closing.signal.aborted && alive(master) && !cut()) {
      await openWanted()
      await pause(checkEveryMs, master.exited, closed)
      if (closing.signal.aborted || !alive(master)) break
      if (!(await answers()) && clock.now().getTime() - answeredAt >= ANSWERED_WITHIN_MS) break
    }
    setUp(false)
    await inTurn(async () => opened.clear())
    await end(master)
  }

  async function keep(): Promise<void> {
    await end(null)
    let tries = 0
    while (!closing.signal.aborted) {
      if (cut()) {
        tries = 0
        await pause(CUT_LOOK_MS, closed)
        continue
      }
      const master = await connect()
      if (master) {
        tries = 0
        await hold(master)
      }
      if (closing.signal.aborted) break
      await backoff(Math.min(BACKOFF_FIRST_MS * 2 ** tries, BACKOFF_MAX_MS), closed)
      tries++
    }
  }

  let kept: Promise<void> | null = null
  return ok({
    state,
    run,
    copy,
    addForward(key, remoteSocket, localSocket) {
      const refused = tooLong('local', localSocket)
      if (refused !== null) return Promise.resolve(err(portError('refused', refused)))
      return inTurn(async () => {
        const forward = { remoteSocket, localSocket }
        const before = wanted.get(key)
        if (before && opened.has(key) && specOf(before) === specOf(forward)) return ok(undefined)
        if (before) await cancel(key, before)
        wanted.set(key, forward)
        return state().up ? open(key, forward) : down()
      })
    },
    dropForward(key) {
      return inTurn(async () => {
        const forward = wanted.get(key)
        if (!forward) return ok(undefined)
        wanted.delete(key)
        complained.delete(key)
        return cancel(key, forward)
      })
    },
    start() {
      kept ??= keep().catch((error: unknown) => log(`the link stopped: ${String(error)}`))
    },
    async close() {
      closing.abort()
      await kept
    },
  })
}
