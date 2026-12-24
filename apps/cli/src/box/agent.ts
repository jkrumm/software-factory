import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { createServer, connect, type Socket } from 'node:net'
import { join, relative, resolve } from 'node:path'
import { type BoxAnswer, BoxCall, BoxEnd, type BoxFile, BOX_PROTOCOL } from '@software-factory/contract'
import { encodeFrame, readFrames } from './frames.ts'
import { type Cost, costMeter, endProcesses, RUN_MARK } from './processes.ts'
import { changesOf, readTree, startTree, type Tree, withIgnored, writeChanges } from './tree.ts'

/**
 * The agent of a step box: one process in the container, with bun and git and nothing else, that keeps the worktree at a
 * known tree and runs one command at a time in it. A client reaches it through a unix socket (`connect` bridges the stdio
 * of a `docker exec` to it). A run belongs to the agent, not to the connection that asked for it: its output is kept in a
 * file and read again from any offset, its end is kept under its id, and a second run with that id starts nothing.
 */

export interface AgentOptions {
  /** the worktree, checked out: it starts from its index's tree, or from none when a file differs */
  root: string
  /** where runs are kept, outside the worktree */
  state: string
  socket: string
  /** from TERM to KILL */
  graceMs?: number
  /** the output kept of one run */
  maxOutputBytes?: number
  cgroup?: string
  /** a run no client has asked about for this long is ended */
  orphanMs?: number
}

const GRACE_MS = 10_000
/** Twice the client's own patience (`held.ts`): by then it has given the run up. */
const ORPHAN_MS = 60_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
/** Runs whose output is kept once they have ended; an end stays as long as the box. */
const KEPT_OUTPUTS = 8
/** The most output in one frame. */
const PIECE_BYTES = 256 * 1024
/** How long a pipe may stay open after the run's last process is gone. */
const PIPE_MS = 2_000
/** More changed files than this are "not known": a command that rewrote its world. */
const MAX_FILES = 100_000

type Stream = 'stdout' | 'stderr'

interface Run {
  id: string
  dir: string
  bytes: number
  cut: boolean
  /** where the output passes from one stream to the other */
  turns: { at: number; stream: Stream }[]
  end: BoxEnd | null
  stopped: 'limit' | 'cancelled' | 'orphaned' | null
  /** when a client last asked about it: `run`, `attach`, `beat` or `cancel` */
  askedAt: number
  /** the process group, once the command has started */
  group: number | null
  /** the error of an output that could not be kept */
  unkept: string | null
  /** those who wait for more output or the end */
  waiting: Set<() => void>
}

interface Client {
  send(answer: BoxAnswer, bytes?: Uint8Array): Promise<void>
  gone: boolean
}

const wake = (run: Run): void => {
  for (const go of run.waiting) go()
  run.waiting.clear()
}

const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const LOST = {
  end: 'lost',
  reason: 'agent_gone',
  message: 'the agent went away while the command ran',
  exitCode: null,
  cpuSeconds: null,
  peakRssMib: null,
  outputBytes: 0,
  outputCut: false,
  files: null,
} satisfies BoxEnd

/** A run as an earlier agent left it on disk; one with no end was under way when that agent went. */
function storedRun(runs: string, id: string): Run {
  const dir = join(runs, id)
  const at = join(dir, 'end.json')
  const { end, turns } = existsSync(at)
    ? (JSON.parse(readFileSync(at, 'utf8')) as { end: unknown; turns: Run['turns'] })
    : { end: LOST, turns: [] }
  const parsed = BoxEnd.parse(end)
  return {
    id,
    dir,
    bytes: parsed.outputBytes,
    cut: parsed.outputCut,
    turns,
    end: parsed,
    stopped: null,
    askedAt: 0,
    group: null,
    unkept: null,
    waiting: new Set(),
  }
}

/** Starts the agent; resolves once it listens. */
export async function startAgent(options: AgentOptions): Promise<{ close(): Promise<void> }> {
  const root = resolve(options.root)
  const state = resolve(options.state)
  if (!relative(root, state).startsWith('..')) throw new Error('the state directory must be outside the worktree')
  const runsDir = join(state, 'runs')
  mkdirSync(runsDir, { recursive: true })
  const graceMs = options.graceMs ?? GRACE_MS
  const maxOutput = options.maxOutputBytes ?? MAX_OUTPUT_BYTES
  const orphanMs = options.orphanMs ?? ORPHAN_MS

  const runs = new Map(readdirSync(runsDir).map((id) => [id, storedRun(runsDir, id)]))
  /** ended runs whose output may still be there; this agent's own come after an earlier one's */
  const outputs = [...runs.keys()]
  let current: Run | null = null
  let applying = false

  /** the tree the worktree was brought to, its files then and now, and what runs changed in between */
  let tree = await startTree(root)
  let applied: Tree = await readTree(root)
  let files: Tree = applied
  let changed: BoxFile[] = []

  /** What the command left different, and with it the box's own record; an unreadable worktree is no known tree any more. */
  const readChanges = async (): Promise<{ files: BoxFile[] | null; message: string | null }> => {
    try {
      const before = files
      const after = await readTree(root, before)
      const byRun = changesOf(before, after)
      if (byRun.length > MAX_FILES) throw new Error(`the command changed ${byRun.length} files`)
      const known = await withIgnored(root, byRun)
      changed = before === applied ? known : await withIgnored(root, changesOf(applied, after))
      files = after
      return { files: known, message: null }
    } catch (error) {
      tree = null
      changed = []
      return { files: null, message: `the changed files are not known: ${wordsOf(error)}` }
    }
  }

  const stop = (run: Run, why: NonNullable<Run['stopped']>): void => {
    if (run.end !== null) return
    run.stopped ??= why
    if (run.group !== null) void endProcesses({ id: run.id, group: run.group, graceMs })
  }

  const keep = (run: Run, fd: number, stream: Stream, chunk: Uint8Array): void => {
    const room = maxOutput - run.bytes
    if (chunk.length > room) run.cut = true
    const kept = chunk.subarray(0, room)
    if (kept.length === 0 || run.unkept !== null) return
    if (run.turns.at(-1)?.stream !== stream) run.turns.push({ at: run.bytes, stream })
    try {
      for (let at = 0; at < kept.length;) {
        const wrote = writeSync(fd, kept, at)
        at += wrote
        run.bytes += wrote
      }
    } catch (error) {
      run.unkept = wordsOf(error)
      run.cut = true
    }
    wake(run)
  }

  /** Runs the command to its end, with every process it started, and says what it was. */
  const execute = async (run: Run, call: Extract<BoxCall, { call: 'run' }>): Promise<Omit<BoxEnd, 'files'>> => {
    const fd = openSync(join(run.dir, 'output'), 'w')
    const meter = costMeter(options.cgroup ?? '/sys/fs/cgroup')
    const output = () => ({ outputBytes: run.bytes, outputCut: run.cut })
    try {
      let proc
      try {
        proc = Bun.spawn(call.command, {
          cwd: join(root, call.cwd ?? ''),
          env: { ...process.env, ...call.env, [RUN_MARK]: run.id },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          // a process group of its own, so its children end with it
          detached: true,
        })
      } catch (error) {
        meter.stop()
        const none = { exitCode: null, cpuSeconds: null, peakRssMib: null }
        return { end: 'infra', reason: 'not_started', message: wordsOf(error), ...none, ...output() }
      }
      run.group = proc.pid
      const readers = (
        [
          ['stdout', proc.stdout],
          ['stderr', proc.stderr],
        ] as const
      ).map(([stream, pipe]) => {
        const reader = pipe.getReader()
        const all = async (): Promise<void> => {
          for (let next = await reader.read(); !next.done; next = await reader.read()) keep(run, fd, stream, next.value)
        }
        return { read: all(), cancel: () => reader.cancel() }
      })
      const limit = setTimeout(() => stop(run, 'limit'), call.limitMs)
      // 128 and the signal for a command a signal ended
      const exitCode = await proc.exited
      clearTimeout(limit)
      // what it left behind ends too, as with a container of its own
      await endProcesses({ id: run.id, group: proc.pid, graceMs })
      const read = Promise.all(readers.map((reader) => reader.read))
      if (!(await Promise.race([read.then(() => true), Bun.sleep(PIPE_MS).then(() => false)])))
        await Promise.all(readers.map((reader) => reader.cancel()))
      const usage = proc.resourceUsage()
      const cost: Cost = meter.stop() ?? {
        cpuSeconds: usage === undefined ? null : Number(usage.cpuTime.total) / 1e6,
        peakRssMib: usage === undefined ? null : Math.round(usage.maxRSS / 1024 / 1024),
        outOfMemory: false,
      }
      return {
        ...verdictOf({ run, exitCode, outOfMemory: cost.outOfMemory }),
        exitCode,
        cpuSeconds: cost.cpuSeconds,
        peakRssMib: cost.peakRssMib,
        ...output(),
      }
    } finally {
      closeSync(fd)
    }
  }

  const start = (call: Extract<BoxCall, { call: 'run' }>): Run => {
    const dir = join(runsDir, call.id)
    // on disk before the command starts: an agent that goes under it finds the run and never starts it again
    mkdirSync(dir)
    // the host reads it as "a run is going on" (`host.ts`, the reaper): removed at the end, which a full disk allows
    writeFileSync(join(dir, 'running'), '')
    const run: Run = {
      id: call.id,
      dir,
      bytes: 0,
      cut: false,
      turns: [],
      end: null,
      stopped: null,
      askedAt: Date.now(),
      group: null,
      unkept: null,
      waiting: new Set(),
    }
    runs.set(run.id, run)
    current = run
    const unasked = setInterval(
      () => {
        if (run.stopped === null && Date.now() - run.askedAt >= orphanMs) stop(run, 'orphaned')
      },
      Math.min(1000, orphanMs / 10),
    )
    const finish = async (): Promise<void> => {
      const ended = await execute(run, call).catch((error: unknown) => ({
        ...LOST,
        end: 'infra' as const,
        reason: 'disk' as const,
        message: wordsOf(error),
      }))
      clearInterval(unasked)
      const { files: left, message } = await readChanges()
      const end: BoxEnd = { ...ended, message: ended.message ?? message, files: left }
      try {
        writeFileSync(join(dir, 'end.json.new'), JSON.stringify({ end, turns: run.turns }))
        renameSync(join(dir, 'end.json.new'), join(dir, 'end.json'))
      } catch {
        // a full disk: this agent still knows the end, and one after it answers "lost"
      }
      rmSync(join(dir, 'running'), { force: true })
      outputs.push(run.id)
      for (const old of outputs.splice(0, Math.max(0, outputs.length - KEPT_OUTPUTS)))
        rmSync(join(runsDir, old, 'output'), { force: true })
      run.end = end
      current = null
      wake(run)
    }
    void finish()
    return run
  }

  /** Sends the output from `offset` on and then the end; a client that goes is left. */
  const follow = async (client: Client, seq: number, run: Run, offset: number): Promise<void> => {
    const path = join(run.dir, 'output')
    // null: an old run whose output is no longer kept, or one that never had any; its end still says how much there was
    let fd: number | null = null
    try {
      let at = offset
      let turn = 0
      while (!client.gone) {
        if (at < run.bytes && (fd !== null || existsSync(path))) {
          fd ??= openSync(path, 'r')
          while ((run.turns[turn + 1]?.at ?? Infinity) <= at) turn++
          const until = Math.min(run.bytes, run.turns[turn + 1]?.at ?? Infinity, at + PIECE_BYTES)
          const piece = Buffer.alloc(until - at)
          const got = readSync(fd, piece, 0, piece.length, at)
          if (got === 0) throw new Error('the kept output is shorter than its record')
          const stream = run.turns[turn]?.stream ?? 'stdout'
          await client.send({ answer: 'output', seq, offset: at, stream }, piece.subarray(0, got))
          at += got
        } else if (run.end !== null) {
          await client.send({ answer: 'ended', seq, end: run.end })
          return
        } else await new Promise<void>((go) => run.waiting.add(go))
      }
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  const ended = async (run: Run): Promise<BoxEnd> => {
    while (run.end === null) await new Promise<void>((go) => run.waiting.add(go))
    return run.end
  }

  const apply = async (call: Extract<BoxCall, { call: 'apply' }>, bytes: Uint8Array): Promise<BoxAnswer> => {
    const { seq } = call
    const refuse = (code: Extract<BoxAnswer, { answer: 'refused' }>['code'], message: string): BoxAnswer => ({
      answer: 'refused',
      seq,
      code,
      message,
    })
    if (call.base !== tree) return refuse('wrong_base', `the box holds ${tree ?? 'no known tree'}, not ${call.base}`)
    if (call.files.reduce((sum, file) => sum + file.size, 0) !== bytes.length)
      return refuse('bad_call', 'the bytes are not the size of the files')
    const named = new Set([...call.deleted, ...call.files.map((file) => file.path)])
    const uncovered = changed.filter((file) => !file.ignored && !named.has(file.path))
    if (uncovered.length > 0) {
      const some = uncovered.slice(0, 5).map((file) => file.path)
      return refuse('uncovered', `${uncovered.length} files a run changed are not named: ${some.join(', ')}`)
    }
    // unknown until proven: an apply that fails halfway leaves neither tree
    tree = null
    try {
      const now = await writeChanges(root, call, bytes)
      if (now !== call.tree) return refuse('wrong_tree', `the box came out at ${now}, not ${call.tree}`)
      files = await readTree(root, files)
      applied = files
      changed = []
      tree = now
      return { answer: 'applied', seq, tree: now }
    } catch (error) {
      return refuse('wrong_tree', wordsOf(error))
    }
  }

  const answer = async (client: Client, call: BoxCall, bytes: Uint8Array): Promise<void> => {
    const { seq } = call
    const refuse = (code: 'busy' | 'unknown_run' | 'wrong_tree', message: string): Promise<void> =>
      client.send({ answer: 'refused', seq, code, message })
    const busy = current === null ? 'an apply is going on' : `run ${current.id} is going on`
    if (call.call === 'status') {
      const run = current === null ? null : { id: current.id, outputBytes: current.bytes }
      return client.send({ answer: 'status', seq, status: { protocol: BOX_PROTOCOL, tree, changed, run } })
    }
    if (call.call === 'apply') {
      if (applying || current !== null) return refuse('busy', busy)
      applying = true
      const done = await apply(call, bytes).finally(() => {
        applying = false
      })
      return client.send(done)
    }
    const known = runs.get(call.id)
    if (known !== undefined) known.askedAt = Date.now()
    if (call.call === 'beat') return client.send({ answer: 'beat', seq })
    if (call.call === 'run') {
      if (known !== undefined) return follow(client, seq, known, 0)
      if (applying || current !== null) return refuse('busy', busy)
      if (tree === null) return refuse('wrong_tree', 'the box holds no known tree')
      return follow(client, seq, start(call), 0)
    }
    if (known === undefined) return refuse('unknown_run', `no run ${call.id} in this box`)
    if (call.call === 'attach') return follow(client, seq, known, call.offset)
    stop(known, 'cancelled')
    return client.send({ answer: 'ended', seq, end: await ended(known) })
  }

  const sockets = new Set<Socket>()
  const serve = async (socket: Socket): Promise<void> => {
    let drained: (() => void) | null = null
    const client: Client = {
      gone: false,
      send: async (head, bytes) => {
        if (client.gone || socket.write(encodeFrame(head, bytes))) return
        await new Promise<void>((go) => {
          const before = drained
          drained = () => {
            before?.()
            go()
          }
        })
      },
    }
    const release = (): void => {
      drained?.()
      drained = null
    }
    socket.on('drain', release)
    socket.on('error', () => {})
    socket.on('close', () => {
      client.gone = true
      sockets.delete(socket)
      release()
      // a follower of a silent run sees that its client went
      if (current !== null) wake(current)
    })
    try {
      for await (const { head, bytes } of readFrames(socket)) {
        const call = BoxCall.safeParse(head)
        if (call.success) {
          // not awaited: a cancel comes in while its run is followed
          answer(client, call.data, bytes).catch(() => socket.destroy())
          continue
        }
        const seq = (head as { seq?: unknown } | null)?.seq
        if (typeof seq !== 'number') break
        await client.send({ answer: 'refused', seq, code: 'bad_call', message: call.error.message })
      }
    } catch {
      // not frames, or cut: either way this pipe is over, and a run goes on without it
    }
    socket.destroy()
  }

  rmSync(options.socket, { force: true })
  const server = createServer((socket) => {
    sockets.add(socket)
    void serve(socket)
  })
  await new Promise<void>((go, fail) => {
    server.once('error', fail)
    server.listen(options.socket, go)
  })
  chmodSync(options.socket, 0o600)

  return {
    close: async () => {
      server.close()
      if (current !== null) {
        const run: Run = current
        stop(run, 'cancelled')
        await ended(run)
      }
      for (const socket of sockets) socket.destroy()
    },
  }
}

/** The verdict on a command that ran; the box's own faults only explain a red. */
function verdictOf(input: {
  run: Pick<Run, 'stopped' | 'unkept'>
  exitCode: number | null
  outOfMemory: boolean
}): Pick<BoxEnd, 'end' | 'reason' | 'message'> {
  const { run, exitCode } = input
  if (run.stopped === 'cancelled') return { end: 'lost', reason: 'cancelled', message: null }
  if (run.stopped === 'orphaned')
    return { end: 'lost', reason: 'cancelled', message: 'no client asked about the run any more' }
  if (run.stopped === 'limit') return { end: 'failed', reason: 'limit', message: 'the command ran past its time limit' }
  if (exitCode === 0) return { end: 'passed', reason: null, message: null }
  if (input.outOfMemory)
    return { end: 'infra', reason: 'memory', message: 'the memory ceiling of the box killed a process' }
  if (run.unkept !== null) return { end: 'infra', reason: 'disk', message: run.unkept }
  // a shell's codes for a command it found but could not run, and for one it did not find
  if (exitCode === 126 || exitCode === 127)
    return { end: 'infra', reason: 'not_started', message: `a command could not start (exit ${exitCode})` }
  return { end: 'failed', reason: null, message: null }
}

/** `agent.js serve <worktree> <state> <socket>` in the container, and `agent.js connect <socket>` as the pipe into it. */
async function main([verb, ...args]: readonly string[]): Promise<void> {
  const [first, state, socket] = args
  if (verb === 'connect' && first !== undefined) {
    const pipe = connect(first)
    pipe.on('error', (error) => {
      console.error(`factory box: ${error.message}`)
      process.exit(1)
    })
    pipe.on('close', () => process.exit(0))
    process.stdin.pipe(pipe)
    pipe.pipe(process.stdout)
    return
  }
  if (verb !== 'serve' || first === undefined || state === undefined || socket === undefined) {
    console.error('usage: agent serve <worktree> <state> <socket> | agent connect <socket>')
    process.exit(2)
  }
  const agent = await startAgent({ root: first, state, socket })
  const close = (): void => void agent.close().then(() => process.exit(0))
  process.on('SIGTERM', close)
  process.on('SIGINT', close)
}

if (import.meta.main) await main(process.argv.slice(2))
