import {
  PLACES_EVERY_MS,
  PLACES_WINDOW_MS,
  placesStep,
  PUSH_HOLD_WINDOW_MS,
  pushStart,
  slowPush,
} from '../domains/capacity/places.ts'
import { landsByPr, PLACES_START } from '../kernel/places.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/**
 * Judges the places count of every project not judged for an hour and stores what it found (`placesStep`). A
 * pull-request project seen for the first time gets its row at the start count. A push project has a row only while its
 * merge windows are slow (`slowPush`): it is looked at every pass until then, starts at the leads it runs, and loses the
 * row once the day's mean hold is short again. An Issue wanted a place when the admission saw one at any look since the
 * last judgment. Running leads are never touched: the count gates admission and resumes. Returns one line per step taken.
 */
export async function placesPass(deps: PlanningDeps): Promise<Result<string[], PortError>> {
  const due = await deps.uow.run(async ({ capacity, planning }) => {
    const stored = await capacity.places()
    const now = deps.clock.now().getTime()
    return ok(
      (await planning.projects()).filter(({ name }) => {
        const row = stored.get(name)
        return !row || now - row.checkedAt.getTime() >= PLACES_EVERY_MS
      }),
    )
  })
  if (!due.ok) return due
  if (due.value.length === 0) return ok([])
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const now = deps.clock.now()
    const stored = await capacity.places()
    const claims = await capacity.claims()
    const lines: string[] = []
    for (const { name, repo, project } of due.value) {
      const row = stored.get(name)
      const pr = landsByPr(project)
      if (!row && pr) {
        const reason = `starts at ${PLACES_START}`
        await capacity.savePlaces(name, { count: PLACES_START, checkedAt: now, steppedAt: now, reason })
        continue
      }
      const figures = await capacity.mergeFigures(name, new Date(now.getTime() - PLACES_WINDOW_MS))
      if (!pr) {
        const day = await capacity.mergeFigures(name, new Date(now.getTime() - PUSH_HOLD_WINDOW_MS))
        if (!row) {
          if (!slowPush(day, figures)) continue
          const start = pushStart(claims.filter((c) => c.repo === repo).length, project.leads, day)
          await capacity.savePlaces(name, { ...start, checkedAt: now, steppedAt: now })
          lines.push(`${name} places ${start.reason}`)
          continue
        }
        if (!slowPush(day)) {
          await capacity.dropPlaces(name)
          lines.push(`${name} places dropped: merge windows are no longer slow`)
          continue
        }
      }
      if (!row) continue
      const wanted = row.wantedAt != null && row.wantedAt >= row.checkedAt
      const step = placesStep(row.count, { ...figures, leads: project.leads, wanted })
      await capacity.savePlaces(name, { ...row, ...(step ? { ...step, steppedAt: now } : {}), checkedAt: now })
      if (step) lines.push(`${name} places ${step.reason}`)
    }
    return ok(lines)
  })
}
