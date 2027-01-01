import { realpathSync } from 'node:fs'
import { relative } from 'node:path'
import { type BoxEnd, type BoxFile, BoxMode, type StepPhases } from '@software-factory/contract'
import { collect } from '../collect.ts'
import { openSinks } from '../redirect.ts'
import { runNativeStep } from '../native-step.ts'
import { returnChanged } from '../returns.ts'
import {
  browserNeverStarted,
  copyBack,
  NO_CORE_DUMP,
  cutStartMark,
  STEP_STARTED_MARK,
  startErrorOf,
  isHostFailure,
  lastLine,
  OUTPUT_KEPT_LINES,
  PREPARE_TIMEOUT_MS,
  preparePart,
  prepareScript,
  pushPart,
  pushSnapshot,
  reachedLine,
  READ_TIMEOUT_MS,
  type RemoteRun,
  repoGit,
  runRemoteStep,
  shq,
  snapshot,
  sshOptions,
  stepSpecOf,
  stepWords,
  tee,
  viaSh,
  nestedInstalls,
} from '../remote-step.ts'
import { type BoxClient, BoxPipeCut, BoxRefused } from './client.ts'
import { type CutTimes, type HeldRun, heldRun } from './held.ts'
import { type BoxHas, BoxBusy, lockfileOf, openBox, type OpenBox, sshHost } from './host.ts'

/**
 * A granted step in the worktree's warm box (`grant.box`): the changes sent to the box's agent, the command run there and
 * its result read back, to the same `RemoteRun` as a container of its own gives. A box that cannot be had or does not
 * take the run ends in the old way (`runRemoteStep`) in the same grant, once; a run the box took is never run twice.
 */

/** An agent that does not answer for this long before the run is not asked further. */
const CALL_TIMEOUT_MS = 120_000
/** The agent's own limit stands behind the caller's, which ends the run first. */
const LIMIT_SLACK_MS = 60_000
const MAX_LIMIT_MS = 2_147_483_647
/** The line a run ends its stderr with: whether it left JUnit files. */
const END_MARK = 'factory:box-end'

type Input = Parameters<typeof runRemoteStep>[0] & {
  /** the command installs packages: it runs in a box only, whose `node_modules` stay there */
  installs?: boolean | undefined
  /** the run limit */
  limitMs: number
  /** given the words that end the run in the box: a signal or the run limit, where no process of ours carries the step */
  stoppable: (stop: () => void) => void
  /** shortened by a test */
  cut?: Partial<CutTimes>
}

/** A box that did not take the step: why, in words for the caller's stderr. */
class NoBox extends Error {
  override name = 'NoBox'
}

const NOTHING_MEASURED = { peakRssMib: null, cpuSeconds: null, tree: null, output: [], failedFiles: [] }

export async function runStep(input: Input): Promise<RemoteRun> {
  if (input.grant.native === true)
    return input.installs ? keptHome('a native step keeps none of what it installs') : runNativeStep(input)
  if (input.grant.box !== true)
    return input.installs ? keptHome('the server gives it no warm box') : runRemoteStep(input)
  try {
    return await runBoxStep(input)
  } catch (error) {
    if (!(error instanceof NoBox)) throw error
    // the run limit or a signal came while the box was asked for: nothing is started after it
    if (!input.finished()) return { exitCode: 130, hostFailed: true, why: 'the run was ended', ...NOTHING_MEASURED }
    if (input.installs) return keptHome(`the warm box did not take it (${error.message})`)
    input.err(`factory: the warm box did not take the step (${error.message}); it runs the old way\n`)
    return runRemoteStep(input)
  }
}

/** An install that no box takes: a container of its own would leave neither the files nor the packages anywhere. */
const keptHome = (why: string): RemoteRun => ({
  exitCode: 255,
  hostFailed: true,
  stayHome: true,
  why: `an install runs off the mini only in a warm box, and ${why}`,
  ...NOTHING_MEASURED,
})

const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function within<T>(answer: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the box did not answer ${what} in ${CALL_TIMEOUT_MS / 1000} s`)),
      CALL_TIMEOUT_MS,
    )
  })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

/**
 * The line a run in a box starts with, standing for what a fresh container and checkout give: an empty JUnit directory and
 * /tmp, no file of an earlier run, and HEAD on a snapshot commit of the tree sent, on top of the caller's HEAD.
 */
function boxWrapper(): string {
  return [
    'rm -rf "$FACTORY_JUNIT_DIR" && mkdir -p "$FACTORY_JUNIT_DIR" || exit 125',
    // only in a box's own container, whose JUnit directory this is: its /tmp is its own, and holds the agent's socket.
    // Not by `/.dockerenv`: these words also run in a test of theirs, inside a step's container
    '[ "$FACTORY_JUNIT_DIR" != /factory/junit ] || find /tmp -mindepth 1 -maxdepth 1 ! -name box.sock -exec rm -rf {} + 2>/dev/null',
    'root=$(git rev-parse --show-toplevel) || exit 125',
    NO_CORE_DUMP,
    // the index as a checkout leaves it: an earlier run may have added to it or taken from it
    'git -C "$root" read-tree --reset "$FACTORY_STEP_TREE" || exit 125',
    'git -C "$root" clean -q -fdx -e node_modules || exit 125',
    'commit=$(GIT_AUTHOR_NAME=factory GIT_AUTHOR_EMAIL=factory@localhost GIT_COMMITTER_NAME=factory GIT_COMMITTER_EMAIL=factory@localhost git commit-tree "$(git write-tree)" -p "$FACTORY_STEP_HEAD" -m "factory step snapshot") && git update-ref --no-deref HEAD "$commit" || exit 125',
    'rm -f "$FACTORY_JUNIT_DIR.end"',
    // the caller's evidence that the command was reached, as in a step's own container
    `echo ${STEP_STARTED_MARK} >&2`,
    '"$@"',
    'rc=$?',
    'junit=0; [ -z "$(ls -A "$FACTORY_JUNIT_DIR" 2>/dev/null)" ] || junit=1',
    // a run that is killed says nothing, and its results are then asked for. Kept in /factory too: output past the
    // agent's cap takes the line with it
    `printf '${END_MARK} %s\\n' "$junit" > "$FACTORY_JUNIT_DIR.end"`,
    'cat "$FACTORY_JUNIT_DIR.end" >&2',
    'exit "$rc"',
  ].join('\n')
}

async function gitText(input: Pick<Input, 'root' | 'env'>, args: readonly string[]): Promise<string | null> {
  const done = await collect(['git', '-C', input.root, ...args], { timeoutMs: 30_000, env: input.env })
  return done.code === 0 ? done.stdout.trim() : null
}

/** The contents of the blobs, one after the other as git's batch answers them. */
async function blobsOf(input: Pick<Input, 'root' | 'env'>, shas: readonly string[]): Promise<Uint8Array[]> {
  const proc = Bun.spawn(['git', '-C', input.root, 'cat-file', '--batch'], {
    env: input.env,
    stdin: Buffer.from(shas.map((sha) => `${sha}\n`).join('')),
    stdout: 'pipe',
    stderr: 'ignore',
  })
  const all = Buffer.from(await new Response(proc.stdout).arrayBuffer())
  let at = 0
  return shas.map((sha) => {
    const end = all.indexOf('\n', at)
    const [name, kind, size] = all.toString('utf8', at, end).split(' ')
    if (name !== sha || kind !== 'blob') throw new Error(`git has no content for ${sha}`)
    const from = end + 1
    at = from + Number(size) + 1
    return all.subarray(from, at - 1)
  })
}

/** Makes the box's worktree `tree`: what differs from the tree it holds, and what its runs left different. */
async function sendTree(input: Pick<Input, 'root' | 'env'>, client: BoxClient, tree: string): Promise<void> {
  const status = await within(client.status(), 'status')
  if (status.run !== null) throw new BoxBusy('the box runs another step')
  const base = status.tree
  if (base === null) throw new Error('the box holds no known tree')
  const left = status.changed.filter((file) => !file.ignored).map((file) => file.path)
  if (base === tree && left.length === 0) return
  const differ = await gitText(input, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', base, tree])
  if (differ === null) throw new Error(`git cannot compare with the box's tree ${base}`)
  const paths = [...new Set([...differ.split('\0').filter((path) => path !== ''), ...left])]
  const listed = await gitText(input, ['ls-tree', '-r', '-z', '--full-tree', tree])
  if (listed === null) throw new Error('git cannot list the worktree')
  const entries = new Map(
    listed.split('\0').map((record) => {
      const [meta = '', path = ''] = record.split('\t')
      const [mode = '', , sha = ''] = meta.split(' ')
      return [path, { mode, sha }]
    }),
  )
  const files = paths.flatMap((path) => {
    const entry = entries.get(path)
    if (entry === undefined) return []
    const mode = BoxMode.safeParse(entry.mode)
    if (!mode.success) throw new Error(`${path} is no file the box takes`)
    return [{ path, mode: mode.data, sha: entry.sha }]
  })
  const contents = await blobsOf(
    input,
    files.map(({ sha }) => sha),
  )
  await within(
    client.apply({
      base,
      tree,
      deleted: paths.filter((path) => !entries.has(path)),
      files: files.map(({ path, mode }, i) => ({ path, mode, content: contents[i] as Uint8Array })),
    }),
    'the changes',
  )
}

/** A stream the output pieces are fed into, for the same reader as a step's ssh session. */
function feed(): { stream: ReadableStream<Uint8Array>; push(bytes: Uint8Array): void; end(): void } {
  let into: ReadableStreamDefaultController<Uint8Array> | undefined
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      into = controller
    },
  })
  return { stream, push: (bytes) => into?.enqueue(bytes), end: () => into?.close() }
}

/**
 * Cuts the first line that opens with `END_MARK` out of a stream and hands on its words; every other byte passes as it
 * came.
 */
function cutEndLine(onLine: (words: string) => void): TransformStream<Uint8Array, Uint8Array> {
  const mark = new TextEncoder().encode(`${END_MARK} `)
  let held = Buffer.alloc(0)
  let found = false
  return new TransformStream({
    transform(chunk, out) {
      if (found) return out.enqueue(chunk)
      held = Buffer.concat([held, chunk])
      const at = held.indexOf(mark)
      if (at === -1) {
        // the longest end that may be the mark's beginning waits for the next chunk
        let keep = Math.min(held.length, mark.length - 1)
        while (keep > 0 && !held.subarray(held.length - keep).equals(mark.subarray(0, keep))) keep--
        if (held.length > keep) out.enqueue(held.subarray(0, held.length - keep))
        held = held.subarray(held.length - keep)
        return
      }
      if (at > 0) out.enqueue(held.subarray(0, at))
      held = held.subarray(at)
      const end = held.indexOf(10)
      if (end === -1) return
      found = true
      onLine(held.toString('utf8', mark.length, end))
      if (held.length > end + 1) out.enqueue(held.subarray(end + 1))
    },
    flush(out) {
      if (!found && held.length > 0) out.enqueue(held)
    },
  })
}

async function runBoxStep(input: Input): Promise<RemoteRun> {
  const { grant } = input
  const spec = stepSpecOf({ id: input.id, grant, root: input.root })
  if ('why' in spec) throw new NoBox(spec.why)
  const root = realpathSync(input.root)
  const cwd = relative(root, realpathSync(input.cwd))
  if (cwd.startsWith('..')) throw new NoBox('the caller stands outside its worktree')
  const ssh = input.ssh ?? ['ssh', ...sshOptions()]
  const host = sshHost(ssh, grant.target)
  const returns = grant.returns ?? []
  const started = Date.now()

  const [head, named] = await Promise.all([
    gitText(input, ['rev-parse', 'HEAD']),
    gitText(input, ['rev-parse', '--abbrev-ref', 'origin/HEAD']),
  ])
  if (head === null) throw new NoBox('the worktree has no HEAD')
  const defaultRef = named?.startsWith('origin/') ? named : null
  let snapshotMs = 0
  // read while the box is asked for; awaited where the tree is first needed
  const snapping = Promise.all([
    snapshot({ root: input.root, carry: [...grant.carry, ...returns], env: input.env }),
    defaultRef === null ? null : gitText(input, ['rev-parse', `refs/remotes/${defaultRef}`]),
  ]).then(([snap, defaultSha]) => {
    snapshotMs = Date.now() - started
    if ('failed' in snap) throw new Error(snap.failed)
    return { ...snap, defaultSha }
  })
  snapping.catch(() => {})

  let prepareMs: number | undefined
  let pushMs: number | undefined
  let pushed = false
  // what the run says of its way to the host: nothing for a warm box that needed no push
  const travel: string[] = []
  const push = async (): Promise<void> => {
    const snap = await snapping
    const from = Date.now()
    const sent = await pushSnapshot({ ...input, ssh, sha: snap.sha, defaultRef })
    if (sent.code !== 0) throw new Error(`the snapshot push failed: ${lastLine(sent.stderr)}`)
    pushed = true
    pushMs = Date.now() - from
    travel.push(pushPart(pushMs, sent.stderr))
  }
  let sendMs = 0
  const opening = Date.now()
  let box: OpenBox
  try {
    const folders = nestedInstalls(root)
    box = await openBox({
      host,
      grant,
      image: spec.image.tag,
      root,
      lockfile: lockfileOf(root, folders),
      folders,
      defaultRef,
      push: async () => {
        const from = Date.now()
        const prepared = await collect(
          [...ssh, grant.target, viaSh(prepareScript({ grant, tag: spec.image.tag, bun: spec.bun }))],
          { stdin: spec.image.dockerfile, timeoutMs: PREPARE_TIMEOUT_MS },
        )
        if (prepared.stderr.trim() !== '') input.err(`${prepared.stderr.trim()}\n`)
        if (prepared.code !== 0) throw new Error(`the step host was not ready (exit ${prepared.code})`)
        prepareMs = Date.now() - from
        travel.push(preparePart(prepareMs, prepared.stderr))
        await push()
        return (await snapping).sha
      },
      send: async (client: BoxClient, had: BoxHas | null) => {
        // the wrapper commits on top of the caller's HEAD, which the host must hold
        const { tree, defaultSha } = await snapping
        if (had !== null && (had.head !== head || (defaultSha !== null && had.base !== defaultSha))) await push()
        const from = Date.now()
        await sendTree(input, client, tree)
        sendMs = Date.now() - from
      },
    })
  } catch (error) {
    throw new NoBox(wordsOf(error))
  }
  const snap = await snapping
  const openMs = Date.now() - opening
  let held: HeldRun | undefined
  const output: string[] = []
  const failedFiles = new Set<string>()
  const disk = { full: false, noMemory: false, lacking: false }
  let noJunit = false
  let startedAt: number | undefined
  // one reader for the line from the stream and from the kept file: a run that wrote nothing has no second word
  const readEnd = (words: string): void => {
    noJunit = words === '0'
  }
  try {
    if (!input.finished()) return ended({ exitCode: 130, why: 'the run was ended before its command' })
    const had = box.how === 'reused' ? 'a warm box' : `a box ${box.how}`
    input.err(reachedLine(Date.now() - started, [had, ...travel]))
    const words = stepWords(input)
    const sinks = openSinks(input.redirect ?? null, input.cwd, input.err)
    const out = feed()
    const err = feed()
    const copied = Promise.all([
      tee(out.stream, sinks.out, output, failedFiles, disk),
      tee(
        err.stream
          .pipeThrough(
            cutStartMark(() => {
              startedAt = Date.now()
            }),
          )
          .pipeThrough(cutEndLine(readEnd)),
        sinks.err,
        output,
        failedFiles,
        disk,
      ),
    ]).catch(() => undefined)
    // the install leaves the box's packages other than the lockfile's: said before it runs, so that however this call ends
    // the next one installs again
    if (input.installs) await host.run(`rm -f "$HOME"/${shq(`${box.dir}.run/lockfile`)}`)
    const sentAt = Date.now()
    let end: BoxEnd | null = null
    let cut: unknown = null
    try {
      held = heldRun({
        client: box.client,
        connect: box.reconnect,
        ...(input.cut === undefined ? {} : { times: input.cut }),
        run: {
          id: input.id,
          command: ['sh', '-c', boxWrapper(), 'sh', ...input.command, ...words.assigned],
          ...(cwd === '' ? {} : { cwd }),
          env: {
            ...Object.fromEntries([...words.passed, ...words.exported]),
            FACTORY_STEP_CORES: String(grant.cores),
            FACTORY_STEP_MEM_MIB: String(grant.memoryMib),
            FACTORY_STEP_HEAD: head,
            FACTORY_STEP_TREE: snap.tree,
          },
          limitMs: Math.min(MAX_LIMIT_MS, input.limitMs + LIMIT_SLACK_MS),
        },
        onOutput: (piece) => (piece.stream === 'stdout' ? out : err).push(piece.bytes),
      })
      const { cancel } = held
      input.stoppable(cancel)
      end = await held.end
    } catch (error) {
      cut = error
    } finally {
      out.end()
      err.end()
      await copied
      sinks.close()
    }
    if (end === null) {
      if (cut instanceof BoxRefused) throw new NoBox(cut.message)
      if (!(cut instanceof BoxPipeCut)) throw cut
      return ended({
        exitCode: 255,
        why: `the connection to the box was lost (${cut.message})`,
        ...(startedAt === undefined ? {} : { startedAt }),
      })
    }
    if (end.outputCut) {
      input.err('factory: the box keeps 64 MiB of output; the rest of this run is gone\n')
      const kept = await host.run(`cat "$HOME"/${shq(`${box.dir}.run/junit.end`)}`)
      if (kept.code === 0) readEnd(kept.stdout.trim().slice(END_MARK.length + 1))
    }
    const stepMs = Date.now() - sentAt
    const resultsFrom = Date.now()
    if (input.junitDir !== undefined && !noJunit)
      await collect(
        ['rsync', '-a', '-e', ssh.map(shq).join(' '), `${grant.target}:${box.dir}.run/junit/`, `${input.junitDir}/`],
        { timeoutMs: READ_TIMEOUT_MS },
      )
    const phases: StepPhases = {
      snapshotMs,
      ...(prepareMs === undefined ? {} : { prepareMs }),
      ...(pushMs === undefined ? {} : { pushMs }),
      boxOpenMs: openMs,
      boxSendMs: sendMs,
      stepMs,
      resultsMs: Date.now() - resultsFrom,
      box: box.how,
    }
    const exitCode =
      end.exitCode ??
      (end.reason === 'not_started' ? 127 : end.reason === 'limit' ? 124 : end.reason === 'cancelled' ? 130 : 255)
    // as with a step's own container: no mark and a failed exit is a run that ended before its command
    const reached = startedAt !== undefined ? true : exitCode !== 0 ? false : undefined
    const measured = {
      ...(reached === undefined ? {} : { started: reached }),
      ...(reached === false ? { startError: startErrorOf(output, end.message ?? 'the command did not start') } : {}),
      ...(startedAt === undefined ? {} : { startedAt }),
      peakRssMib: end.peakRssMib,
      cpuSeconds: end.cpuSeconds,
      phases,
      tree: snap.tree,
      output: output.slice(-OUTPUT_KEPT_LINES),
      failedFiles: [...failedFiles],
      full: disk.full || end.reason === 'disk',
      noMemory: disk.noMemory,
      lacking: disk.lacking,
      ...(end.reason === 'memory' ? { oomKilled: true } : {}),
    }
    if (end.reason === 'agent_gone' || isHostFailure(exitCode))
      return {
        ...measured,
        exitCode,
        hostFailed: true,
        why: `the box answered ${exitCode} (${end.message ?? 'not the step'})`,
      }
    const finished = { exitCode, hostFailed: false, why: null, ...measured }
    const back = await copyBack({
      ...input,
      ssh,
      dir: box.dir,
      returns,
      tree: snap.tree,
      finishedRun: finished,
      measured,
    })
    // an ended run, or one a full disk or a lost return made no result: nothing of its other files is taken
    // the fault words alone are no fault of a green run; a red one for a full disk, no memory or no browser is run again elsewhere
    const hostsFault = ((disk.full || disk.noMemory) && exitCode !== 0) || browserNeverStarted(finished)
    // the copy back is part of reading the results; `back` and `done` hold this same object
    const copiedBack = () => {
      phases.resultsMs = Date.now() - resultsFrom
    }
    if (back.hostFailed || back.refused === true || hostsFault || !input.finished()) {
      copiedBack()
      return back
    }
    const done = await copyChanged({
      ...input,
      ssh,
      dir: box.dir,
      head,
      tree: snap.tree,
      returns,
      files: end.files,
      run: back,
    })
    copiedBack()
    if (input.installs)
      input.err(
        `factory: the install's node_modules stay in the box on ${grant.target}; the mini's are left as they are\n`,
      )
    return done
  } finally {
    if (held === undefined) box.client.close()
    else held.close()
    // neither is waited for: a warm run's time is its step's, and a gone host answers neither
    box.release(
      pushed ? [input.id, `${input.id}-green`].map((ref) => `${repoGit(grant)} update-ref -d refs/steps/${ref}`) : [],
    )
  }

  /** A run that gave no result of the step. */
  function ended(over: { exitCode: number; why: string; startedAt?: number }): RemoteRun {
    return {
      exitCode: over.exitCode,
      hostFailed: true,
      why: over.why,
      ...(over.startedAt === undefined ? {} : { started: true, startedAt: over.startedAt }),
      peakRssMib: null,
      cpuSeconds: null,
      tree: snap.tree,
      output: output.slice(-OUTPUT_KEPT_LINES),
      failedFiles: [...failedFiles],
    }
  }
}

/** Which of `paths` the worktree's git ignores (a tracked file never is). Null: git cannot say. */
async function ignoredHere(input: Pick<Input, 'root' | 'env'>, paths: readonly string[]): Promise<Set<string> | null> {
  if (paths.length === 0) return new Set()
  const done = await collect(['git', '-C', input.root, 'check-ignore', '-z', '--stdin'], {
    env: input.env,
    stdin: paths.map((path) => `${path}\0`).join(''),
    timeoutMs: 30_000,
  })
  // 1: none is ignored
  return done.code === 0 || done.code === 1 ? new Set(done.stdout.split('\0')) : null
}

/**
 * The files the command changed, git-ignored ones aside (those come back only as `returns` names them), into the
 * worktree. Not known, or not fetched: no result of the step here.
 */
async function copyChanged(
  input: Input & {
    ssh: readonly string[]
    dir: string
    /** the caller's HEAD when the step left */
    head: string
    tree: string
    returns: readonly string[]
    files: readonly BoxFile[] | null
    run: RemoteRun
  },
): Promise<RemoteRun> {
  const { run } = input
  const lost = (why: string): RemoteRun => ({ ...run, exitCode: 255, hostFailed: true, stayHome: true, why })
  if (input.files === null) return lost('the files the command changed are not known')
  const tracked = input.files.filter(
    ({ path, ignored }) => !ignored && !input.returns.some((top) => path === top || path.startsWith(`${top}/`)),
  )
  // a carried path is in the box's index, so the box calls it tracked: the worktree's own git says whether it is ignored
  const ignored = await ignoredHere(
    input,
    tracked.map(({ path }) => path),
  )
  if (ignored === null) return lost('git cannot say which of the changed files are ignored')
  const changed = tracked.filter(({ path }) => !ignored.has(path))
  if (changed.length === 0) return run
  // uncommitted work is never written over by a host: where the run changed such a file, nothing is taken and the mini runs it
  const uncommitted = await gitText(input, [
    'diff-tree',
    '-r',
    '-z',
    '--no-renames',
    '--name-only',
    input.head,
    input.tree,
  ])
  if (uncommitted === null) return lost('git cannot say which files hold uncommitted work')
  const dirty = new Set(uncommitted.split('\0'))
  // a red run removes nothing, so its removals write over nothing
  const overwritten = changed.filter(
    ({ path, change }) => dirty.has(path) && (change !== 'removed' || run.exitCode === 0),
  )
  if (overwritten.length > 0)
    return lost(
      `it changed files that hold uncommitted work (${overwritten
        .slice(0, 3)
        .map(({ path }) => path)
        .join(', ')}${overwritten.length > 3 ? ', …' : ''})`,
    )
  const back = await returnChanged({
    ssh: input.ssh,
    remoteShell: input.ssh.map(shq).join(' '),
    target: input.grant.target,
    dir: input.dir,
    root: input.root,
    tree: input.tree,
    written: changed.filter(({ change }) => change !== 'removed').map(({ path }) => path),
    removed: changed.filter(({ change }) => change === 'removed').map(({ path }) => path),
    green: run.exitCode === 0,
    env: input.env,
  })
  if ('lost' in back) return lost(back.lost)
  if ('refused' in back) {
    input.err(`factory: ${back.refused}\n`)
    return { ...run, exitCode: 1, refused: true }
  }
  for (const path of back.kept)
    input.err(`factory: kept ${path} as the worktree has it (changed since the step left, or not writable)\n`)
  if (back.copied.length === 0) return run
  const named = back.copied.slice(0, 3).join(', ')
  input.err(
    `factory: copied back ${back.copied.length} changed file${back.copied.length === 1 ? '' : 's'} (${named}${back.copied.length > 3 ? ', …' : ''})\n`,
  )
  return { ...run, copied: back.copied }
}
