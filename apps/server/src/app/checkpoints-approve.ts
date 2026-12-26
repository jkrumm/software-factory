import {
  miniShellLine,
  needOf,
  QUOTE_REMOTE_PART,
  splitsMiniLine,
  splitsWithoutSecret,
} from '../domains/errands/need.ts'
import type { ErrandRecord } from '../domains/errands/ports.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import { err, ok, portError, err as fail, type Result } from '../kernel/result.ts'
import { outputNote } from '../kernel/run.ts'
import { type CheckpointDeps, type CheckpointError, type CheckpointResult, finishErrand } from './checkpoints.ts'
import { errorAttrs, kindAttrs, reportLine } from '../kernel/telemetry.ts'

/** A run that began this long ago and never reported (the server restarted under it) may be started again. */
export const APPROVED_RUN_STALE_MS = 35 * 60_000
/** A hang guard on an approved command, never a budget: a release or a restart takes minutes. */
export const APPROVED_RUN_HANG_GUARD_MS = 30 * 60_000
const NOTE_MAX = 1500

export interface ErrandApproved {
  errand: ErrandRecord
  /**
   * Resolves when the command ended and what it came to is recorded. The route answers at once and never waits on it (a
   * release can take minutes); a test awaits it. It never rejects.
   */
  done: Promise<void>
}

const refused = (detail: string): Result<never, CheckpointError> => fail({ kind: 'machine_refused', detail })

/**
 * The owner's Approve on an `approval` Errand: its command runs on the mini, here, as the server's own user with the
 * server's secrets left out, and what it came to is recorded the way a pushed run is. Exit 0 goes through the owner's done
 * (`finishErrand`: its check decides whether the Errand closes, and the lead hears it); a failure, a timeout or a command
 * that never started leaves it open with the run's first and last lines, and the second such failure ends it (the same
 * command is not offered a third time). One run at a time per Errand.
 *
 * Refused when the Errand is closed, never reached the owner, needs something else than his yes, or runs already. The route
 * is the owner's and, on his word, the orchestrator's (`relayedBy`); docs/architecture.md says what that does and does not guard.
 * While he is away the checkpoints pass runs the Errands whose command he signed in `factory away set --sign`, marked `away`.
 */
export async function approveErrand(
  deps: CheckpointDeps,
  input: { errandId: ErrandId; relayedBy?: 'orchestrator' | 'away' | undefined; words?: string | undefined },
): Promise<CheckpointResult<ErrandApproved>> {
  const { commands } = deps
  if (!commands) return err(portError('gone', 'this process has no runner for an approved command'))
  const started = await deps.uow.run<ErrandRecord, CheckpointError>(async ({ errands }) => {
    const errand = await errands.lockErrand(input.errandId)
    if (!errand) return err({ kind: 'not_found', what: 'Errand', id: input.errandId })
    if (errand.doneAt) return refused(`${errand.id} is closed already`)
    if (errand.reachedOwnerAt === null) return refused(`${errand.id} has not reached the owner yet`)
    // an older row may have stored `approval` for a line the rule no longer vouches for
    if (
      errand.command !== null &&
      (splitsWithoutSecret(errand.command) ||
        (splitsMiniLine(errand.command) && (errand.need ?? needOf(errand)) === 'approval'))
    )
      return refused(`${errand.id} is not run: ${QUOTE_REMOTE_PART}. Raise it again so.`)
    if (errand.command === null || (errand.need ?? needOf(errand)) !== 'approval')
      return refused(`${errand.id} is not an approval: it needs ${errand.need ?? needOf(errand)}, not his yes alone`)
    const at = deps.clock.now()
    const begun = await errands.startApprovedRun(
      errand.id,
      at,
      new Date(at.getTime() - APPROVED_RUN_STALE_MS),
      input.relayedBy,
    )
    if (!begun)
      return refused(
        input.relayedBy === 'away' && errand.approvedAt !== null
          ? `${errand.id} was approved before: the owner's signature runs a command once`
          : `${errand.id} is closed or its command is running already`,
      )
    const now = await errands.errand(errand.id)
    if (!now) throw new Error(`errand ${errand.id} vanished inside its own transaction`)
    return ok(now)
  })
  if (!started.ok) return started
  return ok({ errand: started.value, done: runApproved(deps, started.value, input.words) })
}

/** Runs the command, outside any transaction, and writes what it came to. Never throws. */
async function runApproved(deps: CheckpointDeps, errand: ErrandRecord, words?: string): Promise<void> {
  const said = words ? `, and he wrote "${words}"` : ''
  const { commands } = deps
  if (!commands || errand.command === null) return
  try {
    const run = await commands.run(miniShellLine(errand.command))
    const status = run.timedOut ? 'timeout' : run.exit === 0 ? 'done' : 'failed'
    const result = await finishErrand(deps, {
      errandId: errand.id,
      note:
        status === 'done'
          ? `${errand.approvalRelayedBy === 'away' ? "run by away, the command signed in the owner's away record" : `approved by the owner${errand.approvalRelayedBy ? ', relayed by the orchestrator' : ''}`}, ran on the mini (exit 0)${said}${run.output === '' ? '' : `: ${outputNote(run.output).slice(0, NOTE_MAX)}`}`
          : null,
      run: { status, exit: run.exit, output: run.output },
    })
    if (!result.ok) {
      reportLine(
        'error',
        `checkpoints: the approved run of ${errand.id} could not be recorded: ${JSON.stringify(result.error)}`,
        'checkpoints.approved_run_not_recorded',
        { ref: errand.id, ...kindAttrs(result.error) },
      )
      return
    }
    // it succeeded and its check still says it is needed: the Errand stays, without a run still marked as going
    if (status === 'done' && result.value.errand.doneAt === null) {
      await deps.uow.run(async ({ errands }) => ok(await errands.clearRun(errand.id)))
    }
  } catch (cause) {
    reportLine(
      'error',
      `checkpoints: the approved run of ${errand.id} failed: ${String(cause).slice(0, 300)}`,
      'checkpoints.approved_run_failed',
      { ref: errand.id, ...errorAttrs(cause) },
    )
  }
}
