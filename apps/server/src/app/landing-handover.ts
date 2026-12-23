import type { HandOverAnswer } from '@software-factory/contract'
import { handsOverLanding, LIGHT_ROLE } from '../domains/leads/light.ts'
import { OUTLIVES_CLOSE } from '../domains/work/effects.ts'
import { replay } from '../domains/work/machine.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { type IssueWriteError, type Recorded, recordIn, type WriteDeps } from './issues.ts'
import type { SeatRoles } from './seat.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** Why the light session takes the landing, as the event and the leaving lead's note say it. */
const REACHED_WINDOW = 'factory land reached the merge window'
const COULD_NOT_LAND = 'the light session could not land'

/**
 * Records `handed_over` inside the caller's transaction and drops what the leaving lead is still owed, as a move-up does:
 * the note that asks for its handover stays, and the finalize waits for the answer.
 */
async function recordHandover(
  work: WorkStore,
  deps: WriteDeps,
  input: { issueId: IssueId; attempt: number; why: string; back?: true; handover?: string },
): Promise<Result<Recorded, IssueWriteError>> {
  const { issueId, attempt, back, handover } = input
  const recorded = await recordIn(work, deps, {
    issueId,
    key: key('handed_over', issueId, attempt),
    event: {
      kind: 'handed_over',
      payload: {
        attempt,
        why: input.why,
        ...(back
          ? { back, ...(handover ? { handover: handover.slice(0, MAX_HANDOVER_CHARS) } : {}) }
          : { ask: 1 as const }),
      },
      actor: 'factory',
    },
  })
  if (recorded.ok && recorded.value.result === 'applied') {
    await work.cancelOpenEffects(
      issueId,
      OUTLIVES_CLOSE,
      deps.clock.now(),
      back ? [] : [key('note_lead', issueId, recorded.value.issue.version)],
    )
  }
  return recorded
}

/** The longest handover the event keeps, as a block's reason in the next lead's brief. */
const MAX_HANDOVER_CHARS = 4_000

/** The light session's block with `--hand-back`: the Issue queues for the seat that built the change. */
export const handBack = (
  work: WorkStore,
  deps: WriteDeps,
  input: { issueId: IssueId; attempt: number; handover: string },
): Promise<Result<Recorded, IssueWriteError>> =>
  recordHandover(work, deps, { ...input, why: COULD_NOT_LAND, back: true })

/**
 * `factory land` is about to ask for the merge window (`issue hand-over`): when the calling lead is above the light row and
 * no landing was handed over before, the Issue goes to a light session and the caller stops. Asked again by the same
 * attempt it says yes again; anyone else is told no, and lands. With `handsOver` false (`FACTORY_LANDING_HANDOVER=off`)
 * no landing is handed over any more; one already handed over goes on as it began.
 */
export async function handOverLanding(
  deps: WriteDeps & { uow: UnitOfWork<{ work: WorkStore }>; roles: SeatRoles; handsOver?: boolean },
  input: { issueId: IssueId; attempt: number },
): Promise<Result<HandOverAnswer, IssueWriteError | PortError>> {
  const { issueId, attempt } = input
  const stays = (why: string) => ok({ handedOver: false, why })
  const light = await deps.roles.role(LIGHT_ROLE)
  if (!light.ok) return light.error.kind === 'refused' ? stays('the role table has no light row') : err(light.error)
  return deps.uow.run<HandOverAnswer, IssueWriteError>(async ({ work }) => {
    const history = await work.history(issueId)
    if (!history) return err({ kind: 'unknown_issue' as const, issueId })
    const already = history.some((record) => {
      const payload = record.payload as { attempt?: unknown; back?: unknown }
      return record.kind === 'handed_over' && payload.attempt === attempt && payload.back !== true
    })
    if (already) return ok({ handedOver: true, why: 'this landing was handed to a light session already' })
    if (deps.handsOver === false) return stays('the handover of landings is off (FACTORY_LANDING_HANDOVER)')
    const issue = replay(issueId, history)
    if (issue.state !== 'working' || issue.attempt !== attempt) return stays('the caller is not the working lead')
    if (issue.landing) return stays('the landing was handed over once already')
    if (!handsOverLanding(issue.ranOn, light.value)) return stays('the lead is not above the light row')
    const recorded = await recordHandover(work, deps, { issueId, attempt, why: REACHED_WINDOW })
    if (!recorded.ok) return recorded
    return ok({ handedOver: recorded.value.result === 'applied', why: recorded.value.event.detail ?? REACHED_WINDOW })
  })
}
