import { isWork } from '../domains/planning/signals.ts'
import type { PlanningStore } from '../domains/planning/ports.ts'
import type { ReleaseStore } from '../domains/quality/release.ts'
import type { Clock } from '../kernel/clock.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface DeployRefusal {
  kind: 'unknown_project' | 'no_cadence'
  detail: string
}

export interface DeployNow {
  /** `asked: false`: an ask of the project was open already, and one release answers both */
  ask(input: {
    project: string
    by: string
  }): Promise<Result<{ project: string; asked: boolean }, DeployRefusal | PortError>>
}

/**
 * `factory deploy now <project>`: stores the ask, and the release loop ships the newest commit that passed a full run
 * (`app/loops/release.ts`). It deploys nothing itself, so a repeated call never starts a second release.
 */
export function deployNow(deps: {
  uow: UnitOfWork<{ planning: Pick<PlanningStore, 'projects'>; releases: Pick<ReleaseStore, 'ask'> }>
  clock: Clock
}): DeployNow {
  return {
    ask: ({ project, by }) =>
      deps.uow.run<{ project: string; asked: boolean }, DeployRefusal>(async ({ planning, releases }) => {
        const found = (await planning.projects()).find((one) => one.name === project)
        if (!found) return err({ kind: 'unknown_project', detail: `no project ${project}` })
        if (!found.project.deploy.cadence || isWork(found))
          return err({
            kind: 'no_cadence',
            detail: `${project} has no deploy.cadence in its project.yaml, so its leads deploy it themselves: nothing is held back here`,
          })
        const at = deps.clock.now()
        const asked = await releases.ask({ key: key('deploy-now', project, at.getTime()), repo: project, by, at })
        return ok({ project, asked })
      }),
  }
}
