import { type CureLimit, parseCure } from '@software-factory/contract'
import type { IssueId } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'

/** A cure that names a project nobody has read would never match a limit: it is refused. */
export async function cureRefusal(
  planning: PlanningStores['planning'],
  cure: CureLimit,
): Promise<Extract<PlanningError, { kind: 'unknown_project' }> | null> {
  if (cure.project === null) return null
  const known = (await planning.projects()).some((project) => project.name === cure.project)
  return known ? null : { kind: 'unknown_project', project: cure.project }
}

export interface CureSaid extends CureLimit {
  stored: boolean
}

/** `issue cures`: stores which limit an Issue cures; the same words again change nothing. */
export async function sayCure(
  deps: PlanningDeps,
  input: { issue: IssueId; limit: string; by: string },
): Promise<Result<CureSaid, PlanningError | PortError>> {
  const cure = parseCure(input.limit)
  if (!cure) return err({ kind: 'refused', detail: `not a limit: ${input.limit}` })
  return deps.uow.run<CureSaid, PlanningError>(async (stores) => {
    if (!(await stores.reads.statesOf([input.issue])).has(input.issue))
      return err({ kind: 'unknown_issue', issue: input.issue })
    const refused = await cureRefusal(stores.planning, cure)
    if (refused) return err(refused)
    const stored = await stores.capacity.addCure({ issue: input.issue, ...cure, by: input.by, at: deps.clock.now() })
    return ok({ ...cure, stored })
  })
}
