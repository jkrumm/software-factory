import { PLACES_EVERY_MS, PLACES_WINDOW_MS, placesStep } from '../domains/capacity/places.ts'
import { landsByPr, PLACES_START } from '../kernel/places.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/**
 * Judges the places count of every pull-request project not judged for an hour (`placesStep`) and stores what it
 * found; a project seen for the first time gets its row at the start count. An Issue wanted a place when the admission
 * saw one at any look since the last judgment. Running leads are never touched: the count gates admission and resumes.
 * Returns one line per step taken.
 */
export async function placesPass(deps: PlanningDeps): Promise<Result<string[], PortError>> {
  const due = await deps.uow.run(async ({ capacity, planning }) => {
    const stored = await capacity.places()
    const now = deps.clock.now().getTime()
    return ok(
      (await planning.projects()).filter(({ name, project }) => {
        const row = stored.get(name)
        return landsByPr(project) && (!row || now - row.checkedAt.getTime() >= PLACES_EVERY_MS)
      }),
    )
  })
  if (!due.ok) return due
  if (due.value.length === 0) return ok([])
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const now = deps.clock.now()
    const stored = await capacity.places()
    const lines: string[] = []
    for (const { name, project } of due.value) {
      const row = stored.get(name)
      if (!row) {
        const reason = `starts at ${PLACES_START}`
        await capacity.savePlaces(name, { count: PLACES_START, checkedAt: now, steppedAt: now, reason })
        continue
      }
      const figures = await capacity.mergeFigures(name, new Date(now.getTime() - PLACES_WINDOW_MS))
      const wanted = row.wantedAt != null && row.wantedAt >= row.checkedAt
      const step = placesStep(row.count, { ...figures, leads: project.leads, wanted })
      await capacity.savePlaces(name, { ...row, ...(step ? { ...step, steppedAt: now } : {}), checkedAt: now })
      if (step) lines.push(`${name} places ${step.reason}`)
    }
    return ok(lines)
  })
}
