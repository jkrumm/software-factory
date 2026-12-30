/**
 * A declared step of a lead on another machine whose container cannot run it (`miniStepOf`): the mini runs it in the
 * attempt's step twin, on a snapshot of this worktree, by the step's own `make` target. From here go the snapshot, the
 * step's name and the values of its `vars`, never the typed command; back come the output, the exit code and the files
 * `returns` names.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RETURN_PATH } from '@software-factory/contract'
import { FactoryError } from './exit.ts'
import { git, must, type RemoteCall, type RemoteLeadSession, request, sink } from './lead-remote.ts'
import type { Io } from './operation.ts'
import { miniStepOf } from './own-slots.ts'
import { makeCommandOf, snapshot } from './remote-step.ts'
import { applyReturns } from './returns.ts'

/** `VAR=value` as make reads it on its command line. */
const ASSIGNED = /^([A-Za-z_]\w*)=([\s\S]*)$/

export interface StepCall {
  command: readonly string[]
  /** `--name`, where one was given */
  name: string | undefined
  again: boolean
  confirm: boolean
}

/** The values the step sees: the environment's and the call's own, the make command line winning. */
function varsOf(
  declared: readonly string[],
  env: Io['env'],
  make: ReturnType<typeof makeCommandOf>,
): Record<string, string> {
  const set = { ...env, ...make?.env }
  const vars: Record<string, string> = {}
  for (const name of declared) {
    const value = set[name]
    // make expands a `$` in an assignment's value: doubled, an environment's value arrives as it was
    if (value !== undefined) vars[name] = value.replaceAll('$', () => '$$')
  }
  // every one of them, so the server refuses what the step does not name
  for (const word of make?.args ?? []) {
    const [, name, value] = ASSIGNED.exec(word) ?? []
    if (name !== undefined && value !== undefined) vars[name] = value
  }
  return vars
}

/** The returned files of `commit` into the worktree. A string says why they are not there. */
async function takeReturns(
  to: RemoteCall & { root: string },
  input: { ref: string; sha: string; tree: string; returns: readonly string[]; green: boolean },
): Promise<{ kept: string[] } | { lost: string }> {
  const outside = input.returns.filter((path) => !RETURN_PATH.test(path))
  if (outside.length) return { lost: `refused, a returned path leaves the worktree: ${outside.join(', ')}` }
  const fetched = await git(to, 'fetch', '--quiet', 'origin', input.ref)
  if (fetched.code !== 0) return { lost: `they could not be fetched: ${fetched.err}` }
  const scratch = await mkdtemp(join(tmpdir(), 'factory-step-'))
  try {
    const staging = join(scratch, 'files')
    const own = { ...to, io: { ...to.io, env: { ...to.io.env, GIT_INDEX_FILE: join(scratch, 'index') } } }
    await must(own, 'read-tree', input.sha)
    await must(own, 'checkout-index', '-a', `--prefix=${staging}/`)
    return await applyReturns({ ...input, root: to.root, staging, env: to.io.env })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** The exit code of the step the mini ran; null: this call is no step the mini runs, so it goes on here. */
export async function remoteStepVerb(
  call: StepCall,
  lead: RemoteLeadSession,
  io: Io,
  cwd: string | undefined,
): Promise<number | null> {
  const top = await git({ io, lead, cwd }, 'rev-parse', '--show-toplevel')
  if (top.code !== 0) return null
  const root = top.out
  const make = makeCommandOf(call.command)
  const targets = make?.args.filter((word) => !ASSIGNED.test(word)) ?? []
  const found = miniStepOf(call.name, targets.length === 1 ? (targets[0] ?? null) : null, root)
  if (found.kind === 'no') return null
  if (found.kind === 'unread') {
    io.err(`factory: project.yaml: ${found.why}; the command runs here\n`)
    return null
  }
  const to = { io, lead, cwd: root, root }
  const out = sink(io, undefined)
  try {
    const shot = await snapshot({ root, carry: [...found.carry, ...found.returns], env: io.env })
    if ('failed' in shot) throw new FactoryError('general', `the worktree could not be snapshot: ${shot.failed}`)
    await must(
      to,
      'push',
      '--quiet',
      '--no-verify',
      'origin',
      `+${shot.sha}:refs/factory/steps/${lead.issue}-${lead.attempt}`,
    )
    io.err(`factory: step "${found.step}" runs on the mini, as make runs it there\n`)
    const flags = [
      ...(call.again || io.env.FACTORY_SLOT_AGAIN === '1' ? ['--again'] : []),
      ...(call.confirm || io.env.FACTORY_SLOT_CONFIRM === '1' ? ['--confirm'] : []),
    ]
    const step = { name: found.step, vars: varsOf(found.vars, io.env, make), sha: shot.sha, tree: shot.tree }
    const ran = await request({ kind: 'step', flags, step }, to, out)
    const returns = ran.asked.returns ?? []
    if (returns.length === 0) return out.end(ran.code)
    const back = ran.written
      ? await takeReturns(to, { ...ran.written, tree: shot.tree, returns, green: ran.code === 0 })
      : { lost: 'the mini gave none back' }
    if ('lost' in back) {
      out.line(`factory: the step's returned files are not in the worktree: ${back.lost}`)
      return out.end(ran.code || 1)
    }
    if (back.kept.length)
      out.line(`factory: the worktree changed during the step and keeps its own: ${back.kept.join(', ')}`)
    return out.end(ran.code)
  } catch (error) {
    if (!(error instanceof FactoryError)) throw error
    out.line(error.toErrorLine())
    return out.end(error.exitCode)
  }
}
