import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { send } from '@software-factory/client'
import { ErrorBody, RELAY_PROGRAMS, RelayAnswer, RelayBody, type RelayJob } from '@software-factory/contract'
import { collect } from './collect.ts'
import { endpointOf } from './endpoint.ts'
import { FactoryError, kindForStatus, usage } from './exit.ts'
import type { Io } from './operation.ts'

/**
 * `factory relay <program> -- <argv>`: a lead on another machine runs a program on the mini, over its socket. What the
 * program writes and its exit code come back as they were; a prepared review is unpacked here (`docs/operations.md`
 * "Lead hosts").
 */
const USAGE = 'factory relay agw -- <agw arguments>'

/** Past the server's own guard on the program it runs. */
const RELAY_TIMEOUT_MS = 31 * 60_000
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

/** `review submit` takes the reviewer's reply on stdin unless `--reply` gives it. */
const readsStdin = (argv: readonly string[]): boolean =>
  argv[0] === 'review' && argv[1] === 'submit' && flagOf(argv, '--reply') === undefined && !argv.includes('--help')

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

export async function relayVerb(argv: readonly string[], io: Io): Promise<number> {
  const [program, separator, ...args] = argv
  const known = RELAY_PROGRAMS.find((name) => name === program)
  if (!known || separator !== '--') throw usage(`relay takes a program (${RELAY_PROGRAMS.join(', ')}), then --`, USAGE)
  const { base, unix } = endpointOf(io.env)
  if (!unix)
    throw usage(
      'relay is for a lead on another machine: FACTORY_API_SOCKET is not set, so run the program itself',
      USAGE,
    )

  const body = RelayBody.safeParse({
    program: known,
    argv: args,
    ...(readsStdin(args) ? { stdin: await io.stdin() } : {}),
  })
  if (!body.success) throw usage('relay: the arguments or stdin are too large', USAGE)
  const answer = await send({
    base,
    unix,
    method: 'POST',
    path: '/v1/relay',
    body: body.data,
    timeoutMs: RELAY_TIMEOUT_MS,
  })
  // never asked again: the program may have run
  if (!answer.reached) throw new FactoryError('network', `no answer from the server: ${answer.reason}`)
  if (answer.status !== 200) {
    const said = ErrorBody.safeParse(answer.json)
    throw new FactoryError(kindForStatus(answer.status), said.success ? said.data.error : `HTTP ${answer.status}`)
  }
  const relayed = RelayAnswer.safeParse(answer.json)
  if (!relayed.success) throw new FactoryError('contract_mismatch', 'the relayed answer does not match the contract')

  const { exit, stdout, stderr, job } = relayed.data
  const rewrite = job
    ? await unpack(job, { cwd: flagOf(args, '--cwd') ?? io.cwd?.() ?? '.', tmp: io.env.TMPDIR || '/tmp' })
    : (text: string) => text
  if (stderr) io.err(rewrite(stderr))
  if (stdout) io.out(rewrite(stdout))
  return exit
}
