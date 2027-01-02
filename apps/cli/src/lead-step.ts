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
import { type MiniStep, miniStepOf } from './own-slots.ts'
import { makeCommandOf, makeValue, snapshot } from './remote-step.ts'
import { applyReturns } from './returns.ts'
import { takeTurn } from './slot-holder.ts'

/** How often a step that waits for another of the attempt looks again. */
const TURN_POLL_MS = 1_000

/**
 * The attempt's one turn at the mini, a lock in the worktree's git directory: the mini runs one step request per attempt,
 * and every snapshot is pushed to the same ref. Held from the push until the returned files are written. A step that must
 * run there waits for it; a relayed one does not (null), as it can run on the lead's host. Returns the release.
 */
async function miniTurn(to: RemoteCall, step: string, wait: boolean): Promise<(() => void) | null> {
  const lock = join(await must(to, 'rev-parse', '--absolute-git-dir'), 'factory-step.lock')
  let said = false
  const onHeld = (): boolean => {
    const note = wait ? `step "${step}" waits: another step` : `"${step}" is not sent: another step`
    if (!said) to.io.err(`factory: ${note} of this attempt is at the mini\n`)
    said = true
    return wait
  }
  const turn = await takeTurn({ lock, pollMs: TURN_POLL_MS, onHeld })
  if (turn && 'failed' in turn) throw new FactoryError('general', turn.failed)
  return turn?.release ?? null
}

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
    if (value !== undefined) vars[name] = makeValue(value)
  }
  // every one of them, so the server refuses what the step does not name
  for (const word of make?.args ?? []) {
    const [, name, value] = ASSIGNED.exec(word) ?? []
    // `factory slot run` on the mini sets this itself: a recipe's line carries it, and no step names it
    if (name !== undefined && value !== undefined && name !== 'FACTORY_SLOT_ACTIVE') vars[name] = value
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

/** A declared `remote: true` step the server sends off the lead's host, and its `make` call without make's own flags. */
export interface Relayed {
  found: Extract<MiniStep, { kind: 'yes' }>
  make: NonNullable<ReturnType<typeof makeCommandOf>>
}

/**
 * The exit code of the step the mini ran; null: this call is no step the mini runs, so it goes on here. A `relayed` step
 * runs on a step host, never on the mini itself (`--off-mini`, so 75 says no host judged it; `--relayed`, so a red one is
 * confirmed by a second step host or counts as not judged); where the mini takes no
 * request, it goes on here too.
 */
export async function remoteStepVerb(
  call: StepCall,
  lead: RemoteLeadSession,
  io: Io,
  cwd: string | undefined,
  relayed?: Relayed,
): Promise<number | null> {
  const top = await git({ io, lead, cwd }, 'rev-parse', '--show-toplevel')
  if (top.code !== 0) return null
  const root = top.out
  const make = relayed?.make ?? makeCommandOf(call.command)
  const targets = make?.args.filter((word) => !ASSIGNED.test(word)) ?? []
  const found = relayed?.found ?? miniStepOf(call.name, targets.length === 1 ? (targets[0] ?? null) : null, root)
  if (found.kind === 'no') return null
  if (found.kind === 'unread') {
    io.err(`factory: project.yaml: ${found.why}; the command runs here\n`)
    return null
  }
  const to = { io, lead, cwd: root, root }
  const out = sink(io, undefined)
  let release: (() => void) | undefined
  try {
    const turn = await miniTurn(to, found.step, !relayed)
    if (!turn) return null
    release = turn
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
    io.err(
      relayed
        ? `factory: step "${found.step}" runs off this host, on the step host the mini picks\n`
        : `factory: step "${found.step}" runs on the mini, as make runs it there\n`,
    )
    const flags = [
      ...(call.again || io.env.FACTORY_SLOT_AGAIN === '1' ? ['--again'] : []),
      ...(call.confirm || io.env.FACTORY_SLOT_CONFIRM === '1' ? ['--confirm'] : []),
      ...(relayed ? ['--off-mini', '--relayed'] : []),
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
    if (relayed) {
      out.end(error.exitCode)
      io.err(`factory: "${found.step}" could not be sent off this host; it runs here\n`)
      return null
    }
    return out.end(error.exitCode)
  } finally {
    release?.()
  }
}
