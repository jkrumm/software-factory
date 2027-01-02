import type { LeadStore } from '../domains/leads/ports.ts'
import { leadKey } from '../domains/leads/names.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { recordIn, type WriteDeps } from './issues.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export type DeafStallDeps = WriteDeps & {
  uow: UnitOfWork<{ work: WorkStore; leads: LeadStore }>
  /** ends the lead's session; without it the session is left as it is */
  endSession?(lead: string): Promise<Result<void, PortError>>
}

/**
 * A lead that began no turn after its notes is not running: the Issue is stalled, which the Console shows, and its session is
 * ended, so the stall's wake starts it anew with the note as its first message. The steward judges a quiet lead by this and
 * the lead tick one whose typed note was lost; both write one key, so an Issue stalls once.
 */
export async function stallDeafLead(
  deps: DeafStallDeps,
  facts: { issue: IssueId; attempt: number; since: number },
  detail: string,
): Promise<Result<boolean, PortError>> {
  const stalled = await deps.uow.run<boolean, PortError>(async ({ work, leads }) => {
    const done = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('stalled', 'steward', 'deaf', facts.issue, facts.since),
      event: {
        kind: 'stalled',
        payload: { attempt: facts.attempt, cause: 'unreported', detail: detail.slice(0, 500) },
        actor: 'factory',
      },
    })
    if (!done.ok) return err(portError('refused', JSON.stringify(done.error)))
    if (done.value.result !== 'applied') return ok(false)
    if (deps.endSession) await leads.markDormant(facts.issue, facts.attempt, deps.clock.now())
    return ok(true)
  })
  if (!stalled.ok || !stalled.value || !deps.endSession) return stalled
  const ended = await deps.endSession(leadKey(facts.issue, facts.attempt))
  return ended.ok ? stalled : ended
}
