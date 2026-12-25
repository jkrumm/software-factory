import type { ErrandCheckReply } from '@software-factory/contract'
import type { ErrandId } from '../domains/errands/errand.ts'
import type { ErrandRecord } from '../domains/errands/ports.ts'
import { err, ok } from '../kernel/result.ts'
import { type CheckpointResult, tellCheckBroken } from './checkpoints.ts'
import { resolveErrand } from './checkpoints-errands.ts'
import type { CheckpointLoopDeps } from './checkpoints-loop.ts'
import { runCheck } from './loops/errands.ts'
import { CHECK_BROKEN_NOTE, probeOf } from '../domains/errands/request.ts'

export interface ErrandChecked {
  outcome: ErrandCheckReply['outcome']
  /** the check's own words, or the closing note */
  note: string | null
  errand: ErrandRecord
}

/**
 * Runs one Errand's check now, the way the desk pass does and outside any transaction: a `doneWhen` that exits 0, or
 * exit 1..125 of a check that has exited 0 before, closes the Errand and ends its Issue's wait (the lead hears that nothing is left to do), else it is
 * kept; a check that could not run or has never exited 0 is noted.
 * The lead's way to settle an Errand its check already answers, without waiting for the owner's return or the next pass.
 */
export async function checkErrandNow(
  deps: CheckpointLoopDeps,
  input: { errandId: ErrandId },
): Promise<CheckpointResult<ErrandChecked>> {
  const read = await deps.uow.run(async ({ errands }) => ok(await errands.errand(input.errandId)))
  if (!read.ok) return read
  const errand = read.value
  if (!errand) return err({ kind: 'not_found', what: 'Errand', id: input.errandId })
  if (errand.doneAt) return ok({ outcome: 'already_closed', note: errand.doneNote, errand })
  if (probeOf(errand) === null) return ok({ outcome: 'no_check', note: null, errand })

  const pass = { kept: 0, checkedOut: 0, unrunnable: 0, problems: [] as string[] }
  const refusals: Extract<Awaited<ReturnType<typeof resolveErrand>>, { ok: false }>[] = []
  await runCheck(
    {
      uow: deps.uow,
      clock: deps.clock,
      checks: deps.checks,
      broken: async (found, line) => {
        await tellCheckBroken(deps, found, line)
      },
      resolve: async (found, why) => {
        const closed = await resolveErrand(deps, found.id, why)
        if (!closed.ok) refusals.push(closed)
        return closed.ok && closed.value
      },
    },
    errand,
    pass,
  )
  // the check said "not needed" but the close was refused: say so, never "needed"
  if (refusals[0]) return refusals[0]
  const after = await deps.uow.run(async ({ errands }) => ok(await errands.errand(input.errandId)))
  if (!after.ok) return after
  const now = after.value ?? errand
  if (now.doneAt) return ok({ outcome: 'closed', note: now.doneNote, errand: now })
  const broken = now.checkNote?.startsWith(CHECK_BROKEN_NOTE) === true
  return ok({
    outcome: broken ? 'broken' : pass.unrunnable > 0 ? 'unrunnable' : 'needed',
    note: now.checkNote,
    errand: now,
  })
}
