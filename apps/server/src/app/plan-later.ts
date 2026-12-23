import { planStatus } from '../domains/planning/slate.ts'
import { laterPlans, type LaterSince, openBuildsOf } from '../kernel/plan-later.ts'
import type { PlanningStores } from './planning-deps.ts'

/** The plans in phase later (`kernel/plan-later.ts`), read through the stores of the caller's transaction. */
export async function laterPlansOf(stores: {
  planning: Pick<PlanningStores['planning'], 'plans' | 'planEvents' | 'planRows' | 'filedRows'>
  reads: Pick<PlanningStores['reads'], 'statesOf'>
}): Promise<LaterSince> {
  const plans = await stores.planning.plans()
  if (plans.every((plan) => plan.later === null)) return new Map()
  const events = Map.groupBy(await stores.planning.planEvents(), (event) => event.plan)
  const rows = (await stores.planning.planRows()).filter((row) => row.open)
  const filed = await stores.planning.filedRows()
  const issues = rows.flatMap(({ project, key }) => filed.get(`${project}:${key}`) ?? [])
  const states = await stores.reads.statesOf(issues)
  return laterPlans({
    plans,
    closed: new Set([...events].flatMap(([plan, own]) => (planStatus(own) === 'closed' ? [plan] : []))),
    openBuilds: openBuildsOf(
      rows,
      new Set([...filed].flatMap(([ref, issue]) => (states.get(issue) === 'closed' ? [ref] : []))),
    ),
  })
}
