/**
 * `factory land`, `deploy-lock` and `make verify` of a lead on another machine: its host holds no GitHub credential and
 * runs no deploy, so it asks the mini over the lead's socket, streams what the mini's command writes and ends with its
 * exit code. A check step that needs docker goes the same way (`lead-step.ts`).
 */
import { closeSync, openSync, writeSync } from 'node:fs'
import { sendPatient, type Call } from '@software-factory/client'
import {
  attemptBranch,
  ErrorBody,
  landFlagRefusal,
  LeadRequestAnswer,
  type LeadRequestBody,
  LeadRequestLog,
} from '@software-factory/contract'
import { DEPLOY_VARIABLES } from './deploy-holder.ts'
import { endpointOf } from './endpoint.ts'
import { FactoryError, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { callerCwd } from './caller-cwd.ts'

export interface RemoteLeadSession {
  issue: number
  attempt: number
}

/** The lead this process is, when it runs on another machine than the server: a socket to it and a lead's session. */
export function remoteLeadIn(env: Record<string, string | undefined>): RemoteLeadSession | null {
  const lead = /^lead-([1-9][0-9]*)-([1-9][0-9]*)$/.exec(env.FACTORY_SESSION ?? '')
  return env.FACTORY_API_SOCKET && lead ? { issue: Number(lead[1]), attempt: Number(lead[2]) } : null
}

/** How long a call goes on asking a server that does not answer: a deploy of the factory itself restarts it. */
const PATIENCE_MS = 600_000
const POLL_MS = 1_000

/** Where the output goes: the caller's stdout, and `--log` byte for byte with `rc=N` as its last line. */
export function sink(io: Io, path: string | undefined) {
  let fd: number | undefined
  if (path !== undefined) {
    try {
      fd = openSync(path, 'a')
    } catch (error) {
      throw usage(`cannot open log ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const decoder = new TextDecoder()
  let last = 0x0a
  const append = (data: Uint8Array) => {
    if (fd === undefined) return
    let at = 0
    while (at < data.length) at += writeSync(fd, data, at, data.length - at)
  }
  const bytes = (data: Uint8Array) => {
    if (data.length === 0) return
    last = data[data.length - 1] as number
    append(data)
    const text = decoder.decode(data, { stream: true })
    if (text) io.out(text)
  }
  const line = (text: string) => bytes(new TextEncoder().encode(`${text}\n`))
  const end = (code: number): number => {
    const rest = decoder.decode()
    if (rest) io.out(rest)
    if (fd !== undefined) {
      writeSync(fd, `${last === 0x0a ? '' : '\n'}rc=${code}\n`)
      closeSync(fd)
    }
    return code
  }
  return { bytes, line, end }
}

type Sink = ReturnType<typeof sink>

export interface RemoteCall {
  io: Io
  lead: RemoteLeadSession
  /** the checkout; absent: the caller's working directory */
  cwd?: string
}

/** The parsed body of a 200. */
async function ask(call: Omit<Call, 'base' | 'unix'>, io: Io): Promise<unknown> {
  const answer = await sendPatient(
    { ...endpointOf(io.env), ...call },
    { limitMs: () => PATIENCE_MS, onWait: () => io.err('factory: the server does not answer, asking again\n') },
  )
  if (!answer.reached) throw new FactoryError('network', `the server cannot be reached: ${answer.reason}`)
  if (answer.status !== 200) {
    const body = ErrorBody.safeParse(answer.json)
    const kind = answer.status === 409 ? 'conflict' : answer.status === 503 ? 'network' : 'general'
    throw new FactoryError(
      kind,
      body.success ? body.data.error : `the server answered ${answer.status}: ${answer.text}`,
    )
  }
  return answer.json
}

/** Posts the request and streams the mini's output to the end: its exit code, and what it was started as. */
export async function request(
  body: LeadRequestBody,
  to: RemoteCall,
  out: Sink,
): Promise<{ code: number; asked: LeadRequestAnswer; written: LeadRequestLog['written'] }> {
  const { io, lead } = to
  const path = `/v1/issues/issue_${lead.issue}/requests`
  // asked twice it attaches to the one that runs, so a lost answer is asked again
  const posted = await ask({ method: 'POST', path, body, replayable: true, timeoutMs: 900_000 }, io)
  const asked = LeadRequestAnswer.parse(posted)
  if (asked.attached) {
    const flags = asked.flags.join(' ') || 'no flag'
    io.err(`factory: a ${asked.kind} of this attempt runs already, with ${flags}: attached to it\n`)
  }
  for (let offset = 0; ;) {
    const read = await ask(
      { method: 'GET', path: `${path}/${asked.kind}`, query: { id: asked.id, offset: String(offset) } },
      io,
    )
    const log = LeadRequestLog.parse(read)
    const data = Buffer.from(log.data, 'base64')
    out.bytes(data)
    offset = log.next
    if (!log.running) {
      if (log.notice) out.line(`factory: ${log.notice}`)
      return { code: log.exit ?? 1, asked, written: log.written }
    }
    if (data.length === 0) await Bun.sleep(POLL_MS)
  }
}

export interface Git {
  code: number
  out: string
  err: string
}

export async function git(to: RemoteCall, ...args: string[]): Promise<Git> {
  const child = Bun.spawn(['git', ...args], {
    cwd: to.cwd ?? callerCwd(),
    env: to.io.env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code: await child.exited, out: out.trim(), err: err.trim() }
}

export async function must(to: RemoteCall, ...args: string[]): Promise<string> {
  const ran = await git(to, ...args)
  if (ran.code !== 0) throw new FactoryError('general', `git ${args.join(' ')} failed: ${ran.err || ran.out}`)
  return ran.out
}

/**
 * Pushes the checkout's branch to the out repo under its own name: a bare `git push origin` fails on a branch with no
 * upstream (Issue 13487). Forced, as `open` sets the lead's push: a rebased
 * branch is no fast-forward.
 */
async function pushBranch(to: RemoteCall): Promise<Git> {
  const named = await git(to, 'symbolic-ref', '--short', 'HEAD')
  if (named.code !== 0) return named
  return git(to, 'push', '--quiet', 'origin', `+HEAD:refs/heads/${named.out}`)
}

async function mustPushBranch(to: RemoteCall): Promise<void> {
  const pushed = await pushBranch(to)
  if (pushed.code !== 0)
    throw new FactoryError('general', `git push --quiet origin failed: ${pushed.err || pushed.out}`)
}

/**
 * Moves the lead's checkout to the branch as the mini gave it back through the hub, its rebase included, and pushes it to
 * the out repo from here: a push from the mini would run the lead's hooks outside its container. Only a checkout that
 * still stands where the land started moves; a commit made since stays, and the lead is told how to reconcile.
 */
async function follow(to: RemoteCall, out: Sink, head: string | null, back: LeadRequestLog['written']): Promise<void> {
  // the hub then holds what an earlier land left there, which may be behind this checkout
  if (back === null) return
  await must(to, 'fetch', '--quiet', 'origin')
  await must(to, 'fetch', '--quiet', 'origin', back.ref)
  const here = await must(to, 'rev-parse', 'HEAD')
  if (here !== back.sha) {
    if (here !== head) {
      out.line(`factory: the checkout moved during the land and stays; the mini's branch is ${back.sha}: git rebase it`)
      return
    }
    const moved = await git(to, 'reset', '--quiet', '--keep', back.sha)
    if (moved.code !== 0) {
      out.line(`factory: the checkout stays, git reset --keep ${back.sha} failed: ${moved.err}`)
      return
    }
  }
  const pushed = await pushBranch(to)
  if (pushed.code !== 0)
    out.line(`factory: the branch was not pushed to the out repo, push it: git push: ${pushed.err}`)
}

/** `--log` is this side's; every other word is a flag of land, sent as it is. */
function landWords(words: readonly string[]): { log: string | undefined; flags: string[] } {
  let log: string | undefined
  const flags: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string
    if (word === '--log' || word.startsWith('--log=')) {
      log = word === '--log' ? words[++i] : word.slice('--log='.length)
      if (!log) throw usage('land: --log needs a file')
    } else flags.push(word)
  }
  const wrong = landFlagRefusal(flags)
  if (wrong) throw usage(`land: ${wrong}`)
  return { log, flags }
}

export async function remoteLandVerb(words: readonly string[], to: RemoteCall): Promise<number> {
  const { log, flags } = landWords(words)
  const out = sink(to.io, log)
  let code = 1
  try {
    if (await must(to, 'status', '--porcelain', '--untracked-files=no'))
      throw new FactoryError('conflict', 'land: the checkout has uncommitted changes: commit them first')
    // the mini fetches and lands the attempt's branch whatever is pushed here: a land of another one would report that
    const own = attemptBranch(to.lead.issue, to.lead.attempt)
    const at = await git(to, 'symbolic-ref', '--short', 'HEAD')
    if (at.out !== own)
      throw new FactoryError(
        'conflict',
        `land: the mini lands only this attempt's branch ${own}, and the checkout is on ${at.out || 'no branch'}: commit on ${own} and land from it (\`factory plan put\` runs on the mini)`,
      )
    await mustPushBranch(to)
    const ran = await request({ kind: 'land', flags }, to, out)
    code = ran.code
    await follow(to, out, ran.asked.head, ran.written)
  } catch (error) {
    if (!(error instanceof FactoryError)) throw error
    out.line(error.toErrorLine())
    code = error.exitCode
  }
  return out.end(code)
}

/** `make verify` and `verify-*` in the attempt's twin, at the commit pushed here. */
export async function remoteVerifyVerb(targets: string[], to: RemoteCall): Promise<number> {
  const out = sink(to.io, undefined)
  // untracked files too: a new test that is not committed would read as passed
  if (await must(to, 'status', '--porcelain'))
    throw new FactoryError('conflict', 'make verify: the checkout has uncommitted changes: commit them first')
  await mustPushBranch(to)
  const head = await must(to, 'rev-parse', 'HEAD')
  const ran = await request({ kind: 'verify', flags: targets, head }, to, out)
  return out.end(ran.code)
}

/** The project's `make deploy`, with no deploy variable as the request carries none: the one thing the mini runs for it: the server builds the command itself. */
export async function remoteDeployVerb(
  input: { project: string; command: readonly string[] },
  to: RemoteCall,
): Promise<number> {
  const [program, ...args] = input.command
  const others = args.filter((word, i) => word !== '-B' && word !== '-C' && args[i - 1] !== '-C')
  if (program !== 'make' || others.join(' ') !== 'deploy')
    throw usage(
      `on a lead host deploy-lock runs only the project's make deploy on the mini, not: ${input.command.join(' ')}`,
      '',
      `factory deploy-lock --project ${input.project} -- make deploy`,
    )
  // dropped on the way, DRY_RUN=1 would deploy for real
  const set = DEPLOY_VARIABLES.filter((name) => to.io.env[name])
  if (set.length)
    throw usage(
      `on a lead host deploy-lock cannot pass ${set.join(', ')} to the mini, whose deploy would run without: nothing ran. Unset for a real deploy of the default ref`,
    )
  const out = sink(to.io, undefined)
  const ran = await request({ kind: 'deploy', flags: [], project: input.project }, to, out)
  return out.end(ran.code)
}
