import type { StoredProject } from '../domains/planning/sync.ts'
import { type AccountReading, unknownAccounts } from '../domains/capacity/accounts.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'
import { type PlanView, planViews } from './planning-row-states.ts'

export interface ProjectState {
  project: StoredProject
  /** its plan with the state of every row; null: no plan on the default branch */
  plan: PlanView | null
}

/**
 * A listed account no reading carries is said in the project's warnings (read time only; nothing is stored): the list
 * would otherwise wait for an account that is not there. An empty list or no readings yet says nothing.
 */
function withAccountWarning(project: StoredProject, readings: readonly AccountReading[]): StoredProject {
  const missing = readings.length === 0 ? [] : unknownAccounts(project.project.accounts ?? [], readings)
  if (missing.length === 0) return project
  const warning = `accounts: no reading carries ${missing.join(', ')}; a lead of this repo waits for the listed accounts only`
  return { ...project, projectWarnings: [...project.projectWarnings, warning] }
}

/** A store whose every call first looks whether anybody still waits: with `signal` aborted it rejects with the reason. */
function stoppingStore<S extends object>(store: S, signal: AbortSignal | undefined): S {
  if (!signal) return store
  return new Proxy(store, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) =>
        signal.aborted ? Promise.reject(signal.reason) : Reflect.apply(value, target, args)
    },
  })
}

/** Every project the factory has read, with its plan rows as they stand. Reads only; `signal` aborted, it stops before its next query. */
export async function projectStates(
  deps: PlanningDeps,
  signal?: AbortSignal,
): Promise<Result<ProjectState[], PortError>> {
  return deps.uow.run(async (all) => {
    const stores = {
      planning: stoppingStore(all.planning, signal),
      reads: stoppingStore(all.reads, signal),
      capacity: stoppingStore(all.capacity, signal),
    }
    const projects = await stores.planning.projects()
    const plans = await planViews(stores, deps.clock.now())
    const readings = await stores.capacity.latestReadings()
    return ok(
      projects.map((project) => ({
        project: withAccountWarning(project, readings),
        plan: plans.find((p) => p.project === project.name) ?? null,
      })),
    )
  })
}
