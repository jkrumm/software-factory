import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fetchPatient, sendPatient } from '@software-factory/client'
import {
  ErrorBody,
  RELAY_PROGRAMS,
  RelayAnswer,
  RelayBody,
  RelayEvent,
  type RelayJob,
  VERIFY_TARGET,
} from '@software-factory/contract'
import { collect } from './collect.ts'
import { endpointOf } from './endpoint.ts'
import { FactoryError, kindForStatus, usage } from './exit.ts'
import { remoteLeadIn, remoteVerifyVerb } from './lead-remote.ts'
import type { Io } from './operation.ts'
import { restartPatience } from './restart-wait.ts'

/**
 * `factory relay <program> -- <argv>`: a lead on another machine runs a program on the mini, over its socket. What the
 * program writes and its exit code come back as they were; a prepared review is unpacked here (`docs/operations.md`
 * "Lead hosts"). gh and rollhook answer as they write. `make` of verify targets is a request of its own
 * (`lead-remote.ts`).
 */
const USAGE = 'factory relay <program> -- <arguments>'
/** Whose answer is a stream of `RelayEvent` lines; a refusal of one is a plain answer. */
const STREAMED = new Set(['gh', 'rollhook'])

/** Past the server's own guard on the program it runs. */
const RELAY_TIMEOUT_MS = 31 * 60_000
/** A watch of gh runs an hour at most. */
const STREAM_MORE_MS = 30 * 60_000
const GIT_MS = 10 * 60_000

/** The flag's value as agw reads it, `--x v` or `--x=v`; the last one wins. */
function flagOf(argv: readonly string[], name: string): string | undefined {
  let value: string | undefined
  argv.forEach((token, i) => {
    if (token === name) value = argv[i + 1]
    else if (token.startsWith(`${name}=`)) value = token.slice(name.length + 1)
  })
  return value
}

/** Whether the program reads stdin, which is then sent along; asked for no other call, so none waits on a terminal. */
function readsStdin(program: string, argv: readonly string[]): boolean {
  if (argv.includes('--help')) return false
  // `review submit` takes the reviewer's reply on stdin unless `--reply` gives it, `prose-gate` the rewrite
  if (program === 'agw' && argv[0] === 'review' && argv[1] === 'submit') return flagOf(argv, '--reply') === undefined
  if (program === 'agw' && argv[0] === 'prose-gate') return flagOf(argv, '--rewrite') === undefined
  if (program === 'gh' && argv[0] === 'pr' && argv[1] === 'edit')
    return (flagOf(argv, '--body-file') ?? flagOf(argv, '-F')) === '-'
  return false
}

async function git(cwd: string, args: string[]): Promise<string> {
  const out = await collect(['git', '-C', cwd, ...args], { timeoutMs: GIT_MS })
  if (out.code !== 0)
    throw new FactoryError('general', `git ${args.join(' ')} failed: ${out.stderr.trim() || `exit ${out.code}`}`)
  return out.stdout.trim()
}

/** Every mini path becomes its local one in one pass, the longest first: a tree is inside its job dir. */
function rewriter(paths: readonly (readonly [string, string])[]): (text: string) => string {
  const local = new Map(paths)
  const pattern = [...local.keys()]
    .sort((a, b) => b.length - a.length)
    .map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  return (text) => text.replace(new RegExp(pattern, 'g'), (path) => local.get(path) ?? path)
}

/**
 * Writes the job dir beside the lead's clone, with a detached worktree of that clone at the job's head as its tree, and
 * answers the rewrite of the mini's paths.
 */
async function unpack(job: RelayJob, at: { cwd: string; tmp: string }): Promise<(text: string) => string> {
  const root = await git(at.cwd, ['rev-parse', '--show-toplevel'])
  const dir = join(at.tmp, 'factory-jobs', job.id)
  const tree = join(dir, 'tree')
  await mkdir(dir, { recursive: true })
  const standing = await collect(['git', '-C', tree, 'rev-parse', '--show-toplevel', 'HEAD'], { timeoutMs: GIT_MS })
  const [top, head] = standing.stdout.trim().split('\n')
  // a job handed back again keeps its tree; anything else there is replaced
  if (standing.code !== 0 || head !== job.head || !top?.endsWith(`/${job.id}/tree`)) {
    await rm(tree, { recursive: true, force: true })
    await git(root, ['worktree', 'prune'])
    await git(root, ['worktree', 'add', '--detach', '--quiet', tree, job.head])
  }
  const rewrite = rewriter([
    [job.worktree, tree],
    [job.jobDir, dir],
    ...job.checkouts.map((checkout) => [checkout, root] as const),
  ])
  for (const file of job.files) {
    if (basename(file.path) !== file.path || file.path === '..' || file.path === 'tree')
      throw new FactoryError('contract_mismatch', `the job dir names a file that is not in it: ${file.path}`)
    await writeFile(join(dir, file.path), rewrite(Buffer.from(file.base64, 'base64').toString('utf8')))
  }
  return rewrite
}

/** The verify targets `make <args>` names, at this checkout's root or `-C` it; null: it asks for anything else. */
async function verifyTargets(args: readonly string[], cwd: string): Promise<string[] | null> {
  const targets: string[] = []
  let dir = cwd
  for (let i = 0; i < args.length; i++) {
    const word = args[i] as string
    if (word === '-C') dir = resolve(dir, args[++i] ?? '')
    else if (VERIFY_TARGET.test(word)) targets.push(word)
    else return null
  }
  if (!targets.length) return null
  // the mini runs the twin's root Makefile, so a directory below it has targets of its own
  const root = await git(cwd, ['rev-parse', '--show-toplevel'])
  return (await realpath(dir).catch(() => null)) === root ? targets : null
}

/** Writes each piece as it arrives and answers the program's exit code. */
async function follow(body: ReadableStream<Uint8Array>, io: Io): Promise<number> {
  const out = new TextDecoder()
  const err = new TextDecoder()
  const lines = new TextDecoder()
  let rest = ''
  let exit: number | undefined
  const take = (line: string) => {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      raw = null
    }
    const event = RelayEvent.safeParse(raw)
    if (!event.success) throw new FactoryError('contract_mismatch', 'the relayed stream does not match the contract')
    if ('exit' in event.data) exit = event.data.exit
    else if ('out' in event.data) io.out(out.decode(Buffer.from(event.data.out, 'base64'), { stream: true }))
    else io.err(err.decode(Buffer.from(event.data.err, 'base64'), { stream: true }))
  }
  try {
    for await (const chunk of body) {
      const whole = (rest + lines.decode(chunk, { stream: true })).split('\n')
      rest = whole.pop() ?? ''
      whole.forEach(take)
    }
  } catch (error) {
    if (error instanceof FactoryError) throw error
    throw new FactoryError(
      'network',
      `the relayed stream broke: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (exit === undefined) throw new FactoryError('network', 'the relayed stream ended without an exit code')
  return exit
}

const refusedBy = (status: number, json: unknown): FactoryError => {
  const said = ErrorBody.safeParse(json)
  return new FactoryError(kindForStatus(status), said.success ? said.data.error : `HTTP ${status}`)
}

export async function relayVerb(argv: readonly string[], io: Io): Promise<number> {
  const [program = '', separator, ...args] = argv
  if (!program || separator !== '--')
    throw usage(`relay takes a program (${RELAY_PROGRAMS.join(', ')}), then --`, USAGE)
  const { base, unix } = endpointOf(io.env)
  if (!unix)
    throw usage(
      'relay is for a lead on another machine: FACTORY_API_SOCKET is not set, so run the program itself',
      USAGE,
    )
  const lead = remoteLeadIn(io.env)
  if (program === 'make' && lead) {
    const cwd = io.cwd?.() ?? '.'
    const targets = await verifyTargets(args, cwd)
    if (targets) return remoteVerifyVerb(targets, { io, lead, cwd })
  }

  const body = RelayBody.safeParse({
    program,
    argv: args,
    ...(readsStdin(program, args) ? { stdin: await io.stdin() } : {}),
  })
  if (!body.success) throw usage('relay: the program name, the arguments or stdin are not ones it takes', USAGE)

  // a restart of the server closes the lead's forward until its first lead pass: a refused socket is waited out
  const patience = restartPatience(io.env, (text) => io.err(text))
  let answer: unknown
  if (STREAMED.has(program)) {
    let response: Response
    try {
      response = await fetchPatient(
        `${base.replace(/\/+$/, '')}/v1/relay`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body.data),
          signal: AbortSignal.timeout(RELAY_TIMEOUT_MS + STREAM_MORE_MS),
          unix,
        },
        patience,
      )
    } catch (error) {
      throw new FactoryError(
        'network',
        `no answer from the server: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (response.body && response.headers.get('content-type')?.startsWith('application/x-ndjson'))
      return follow(response.body, io)
    answer = await response.json().catch(() => null)
    if (response.status !== 200) throw refusedBy(response.status, answer)
  } else {
    const sent = await sendPatient(
      {
        base,
        unix,
        method: 'POST',
        path: '/v1/relay',
        body: body.data,
        timeoutMs: RELAY_TIMEOUT_MS,
        replayable: false,
      },
      patience,
    )
    // only a refused connection was asked again: past that the program may have run
    if (!sent.reached) throw new FactoryError('network', `no answer from the server: ${sent.reason}`)
    if (sent.status !== 200) throw refusedBy(sent.status, sent.json)
    answer = sent.json
  }
  const relayed = RelayAnswer.safeParse(answer)
  if (!relayed.success) throw new FactoryError('contract_mismatch', 'the relayed answer does not match the contract')

  const { exit, stdout, stderr, job, files = [] } = relayed.data
  if (files.length) {
    const dir = join(io.env.TMPDIR || '/tmp', 'factory-shots')
    await mkdir(dir, { recursive: true })
    for (const file of files) {
      await writeFile(join(dir, file.name), Buffer.from(file.base64, 'base64'))
      io.out(`picture: ${join(dir, file.name)}\n`)
    }
  }
  const rewrite = job
    ? await unpack(job, { cwd: flagOf(args, '--cwd') ?? io.cwd?.() ?? '.', tmp: io.env.TMPDIR || '/tmp' })
    : (text: string) => text
  if (stderr) io.err(rewrite(stderr))
  if (stdout) io.out(rewrite(stdout))
  return exit
}
