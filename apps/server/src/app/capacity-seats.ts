import { claudeRowOf, filedRoleOf, LEAD_ROLE, LIGHT_ROLE, lightRule } from '../domains/leads/light.ts'
import type { LeadStore } from '../domains/leads/ports.ts'
import { replay } from '../domains/work/machine.ts'
import type { IssueId } from '../kernel/ids.ts'
import { ok } from '../kernel/result.ts'
import { holdsFiledSeat, lightFactsOf, seatOrigin } from './leads-start.ts'
import type { PlanningStores } from './planning-deps.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface SeatRoleDeps {
  uow: UnitOfWork<PlanningStores & { leads: Pick<LeadStore, 'originOf'> }>
  /** the light seat's gate (`lightReaders`); absent: not met */
  lightGate?: (() => Promise<boolean>) | undefined
}

/**
 * The role each of these queued Issues' leads would start on on a lead host, for a host that lists the seats it takes:
 * the Issue's filed or moved-up row, else the light rule's answer, read as `seatOf` reads them. An open row is its
 * rung's Claude row there (`claudeRowOf`). An Issue filed with a tier and no role is absent, and no such host takes
 * it; so is every Issue of a look that could not be read.
 */
export async function seatRolesOf(
  deps: SeatRoleDeps,
  issues: readonly IssueId[],
): Promise<ReadonlyMap<IssueId, string>> {
  const tripwire = (await deps.lightGate?.().catch(() => false)) ?? false
  const read = await deps.uow.run(async ({ work, leads }) => {
    const roles = new Map<IssueId, string>()
    for (const id of issues) {
      const history = await work.history(id)
      if (!history) continue
      const issue = replay(id, history)
      const filed = issue.movedTo ?? (holdsFiledSeat(issue) ? filedRoleOf(issue.seat) : undefined)
      if (filed !== undefined) {
        if (filed) roles.set(id, claudeRowOf(filed))
        continue
      }
      const origin = seatOrigin(history, issue.attempt + 1, await leads.originOf(id))
      roles.set(id, lightRule(lightFactsOf(issue, origin, tripwire)) ? LIGHT_ROLE : LEAD_ROLE)
    }
    return ok(roles)
  })
  return read.ok ? read.value : new Map()
}
