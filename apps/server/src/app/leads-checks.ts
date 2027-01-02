import type { SQL } from 'bun'
import type { Checks, LeadSteps, ShippingWays } from '../domains/leads/ports.ts'
import { isWork } from '../domains/planning/signals.ts'
import { projectOf } from '../domains/planning/sync.ts'
import type { PlanningStore } from '../domains/planning/ports.ts'
import { err, ok, portError } from '../kernel/result.ts'
import { readShipping } from '../read/landing-shipping.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/**
 * The check tiers and the `env` of the project a repo path belongs to, read from the stored project: the one in force, not a
 * worktree's copy. A work repo's lead also gets `GH_CONFIG_DIR` (`FACTORY_GH_CONFIG_DIR_WORK`) so every `gh` it or its children
 * start (`factory land` included) runs as the work account: a shell function that picks the account never reaches a child process.
 * The same rule the reviews loop uses for a work repo; the project's own `env` wins.
 */
export function storedChecks(
  uow: UnitOfWork<{ planning: PlanningStore }>,
  options: { workGhConfigDir?: string | null } = {},
): Checks {
  return {
    of: (repo) =>
      uow.run(async ({ planning }) => ok(projectOf(await planning.projects(), repo)?.project.checks ?? null)),
    work: (repo) =>
      uow.run(async ({ planning }) => {
        const project = projectOf(await planning.projects(), repo)
        return ok(project ? project.source !== 'file' || project.project.work : true)
      }),
    env: (repo) =>
      uow.run(async ({ planning }) => {
        const project = projectOf(await planning.projects(), repo)
        const work = project ? project.source !== 'file' || project.project.work : false
        const account: Record<string, string> =
          work && options.workGhConfigDir ? { GH_CONFIG_DIR: options.workGhConfigDir } : {}
        return ok({ ...account, ...project?.project.env })
      }),
    cadence: (repo) =>
      uow.run(async ({ planning }) => {
        const project = projectOf(await planning.projects(), repo)
        // a work repo releases as its people do (`app/quality-projects.ts`)
        return ok(project && !isWork(project) ? (project.project.deploy.cadence ?? null) : null)
      }),
    merge: (repo) =>
      uow.run(async ({ planning }) => {
        const project = projectOf(await planning.projects(), repo)
        if (!project) return ok(null)
        const rules = project.project.rules ?? []
        // a brief names only what the project file states: a `merge`, `rules`, `members`
        const merger = project.project.merge
        const members = project.source === 'local' ? (project.project.members ?? []) : []
        if (merger === undefined && rules.length === 0 && members.length === 0) return ok(null)
        return ok({ ...(merger ? { merger } : {}), rules, ...(members.length > 0 ? { members } : {}) })
      }),
  }
}

/**
 * The way the project of a repo tests and releases (`shippingOf`), from the stored file and the last seven days. A work repo
 * and a repo no project names have none. A failed read is a port error: the brief then says nothing of it.
 */
export function storedShipping(
  uow: UnitOfWork<{ planning: PlanningStore }>,
  sql: SQL,
  now: () => Date,
  self?: { repo: string; dataDir: string },
): NonNullable<Checks['shipping']> {
  return async (repo) => {
    const named = await uow.run(async ({ planning }) => {
      const project = projectOf(await planning.projects(), repo)
      return ok(project && !isWork(project) ? { name: project.name, mode: project.project.deploy.mode } : null)
    })
    if (!named.ok) return err(named.error)
    if (named.value === null) return ok(null)
    const { name, mode } = named.value
    const read = await readShipping(sql, { now: now(), repo: name, self }).then(
      (rows) => ok(rows[0] ?? null),
      (cause: unknown) => err(portError('unreadable', `shipping: ${String(cause)}`)),
    )
    if (!read.ok) return err(read.error)
    const shipping = read.value
    // the brief speaks of the lead's own deploy: a release workflow of the repo does not change that it has none, and
    // the line says the factory releases nothing rather than that nothing is released
    const releases = mode === 'none' && shipping?.releases.way !== 'together' ? 'none' : shipping?.releases.way
    return ok<ShippingWays | null>(shipping && releases ? { tests: shipping.tests.way, releases } : null)
  }
}

/** The steps a request of a lead on another machine may name: those of the project in force, the default branch's. */
export function storedSteps(uow: UnitOfWork<{ planning: PlanningStore }>): LeadSteps['declared'] {
  return (repo) => uow.run(async ({ planning }) => ok(projectOf(await planning.projects(), repo)?.project.steps ?? {}))
}
