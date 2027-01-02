import { isDonePath, isReadRow } from '@software-factory/contract/plan-folder'
import { planStatus } from '../domains/planning/slate.ts'
import type { StoredProject } from '../domains/planning/sync.ts'
import type { BatchProject } from '../domains/quality/batch.ts'
import type { BatchJudge } from '../domains/quality/batch-proof.ts'
import { issueId, type IssueId } from '../kernel/ids.ts'
import type { PlanInRepo } from '../kernel/plan-together.ts'
import { type PortError, type Result, ok } from '../kernel/result.ts'
import { laterPlansOf } from './plan-later.ts'
import { servedPlans } from './served-plans.ts'
import type { PlanningStores } from './planning-deps.ts'
import type { UnitOfWork } from './unit-of-work.ts'

type Stores = {
  planning: PlanningStores['planning']
  reads: Pick<PlanningStores['reads'], 'statesOf' | 'landedOf' | 'landersOf'>
}

const waitsTogether = (project: StoredProject | undefined): boolean =>
  project !== undefined && (project.project.batch !== undefined || project.project.deploy.cadence !== undefined)

/**
 * Every active plan that is released together, per repo its rows build. A row has landed once its file is in `done/`, its
 * Issue closed (whatever came of it), or its Issue was shipped and waits for its tests, its release or its watch.
 */
export async function plansTogether(
  stores: Stores,
  /** `paused`: a plan that is not going on counts as well, for what it held before */
  also: { paused?: true } = {},
): Promise<PlanInRepo[]> {
  const plans = (await stores.planning.plans()).filter((plan) => plan.release === 'together')
  if (plans.length === 0) return []
  const events = Map.groupBy(await stores.planning.planEvents(), (event) => event.plan)
  const later = await laterPlansOf(stores)
  const goesOn = (id: string) => planStatus(events.get(id) ?? []) === 'active' && !later.has(id)
  const active = new Set(plans.map(({ id }) => id).filter((id) => also.paused || goesOn(id)))
  if (active.size === 0) return []

  const projects = new Map((await stores.planning.projects()).map((project) => [project.name, project]))
  const filed = await stores.planning.filedRows()
  const rows = (await servedPlans(stores.planning)).flatMap(({ project, written }) =>
    written.flatMap(({ row, plan, path, file }) => {
      const id = `${project}/${plan}`
      if (plan === null || !active.has(id) || isReadRow(file ?? undefined)) return []
      const issue = row.issue === undefined ? (filed.get(`${project}:${row.key}`) ?? null) : issueId(row.issue)
      return [{ plan: id, repo: row.repo ?? project, issue, done: path !== null && isDonePath(path) }]
    }),
  )
  const issues = rows.flatMap(({ issue }) => issue ?? [])
  const states = await stores.reads.statesOf(issues)
  const landed = await stores.reads.landedOf(issues)
  const hasLanded = ({ done, issue }: (typeof rows)[number]): boolean =>
    done || (issue !== null && (states.get(issue) === 'closed' || landed.has(issue)))

  return [...Map.groupBy(rows, ({ plan, repo }) => `${plan} ${repo}`).values()].flatMap((own) => {
    const [first] = own
    if (!first) return []
    const named = own.flatMap(({ issue }) => issue ?? [])
    return [
      {
        plan: first.plan,
        repo: first.repo,
        covered: waitsTogether(projects.get(first.repo)),
        rows: own.length,
        left: own.filter((row) => !hasLanded(row)).length,
        issues: new Set<IssueId>(named),
        landed: new Map(
          named.flatMap((id) => {
            const change = landed.get(id)
            return change ? [[id, change.at] as const] : []
          }),
        ),
        untested: named.filter((id) => landed.get(id)?.tests).length,
        ahead: new Set(named.filter((id) => landed.get(id)?.watched)),
      },
    ]
  })
}

/** What the batch and the release ask of such plans, each in a transaction of its own. */
export interface TogetherReads {
  inRepo(project: string): Promise<Result<PlanInRepo[], PortError>>
  /** by `sha`, the Issue whose lead landed the change */
  landersOf(
    project: string,
    changes: readonly { sha: string; at: Date }[],
  ): Promise<Result<Map<string, IssueId>, PortError>>
}

export const togetherReads = (uow: UnitOfWork<Stores>): TogetherReads => ({
  inRepo: (project) => uow.run(async (s) => ok((await plansTogether(s)).filter((plan) => plan.repo === project))),
  landersOf: (project, changes) => uow.run(async ({ reads }) => ok(await reads.landersOf(project, changes))),
})

/** Whether the Issue is a row of a plan released together, whether or not the plan goes on. */
export const isTogether = async (uow: UnitOfWork<Stores>, issue: IssueId): Promise<boolean> => {
  const plans = await uow.run(async (s) => ok(await plansTogether(s, { paused: true })))
  return plans.ok && plans.value.some((plan) => plan.issues.has(issue))
}

/** Whether no full run has judged the landed commit `sha` yet, though one will. */
export async function awaitsTests(
  judge: BatchJudge,
  input: { repo: string; sha: string; batch: BatchProject },
): Promise<Result<boolean, PortError>> {
  const { repo, sha, batch } = input
  const judged = await judge.of({ repo, sha, workflow: batch.workflow, paths: batch.paths })
  if (!judged.ok) return judged
  return ok(judged.value?.[0]?.judgement.state === 'waiting')
}

/**
 * The project whose one full run a ship waits for: its Issue is a row of a plan released together there, and no run has
 * judged its commit. A run that cannot be read holds nothing: the Watch then waits for it as for any other change.
 */
export async function testsWaitOf(
  deps: { uow: UnitOfWork<Stores>; judge: BatchJudge },
  input: { issue: { id: IssueId }; repo: string; sha: string; batch: BatchProject },
): Promise<string | null> {
  const plans = await deps.uow.run(async (s) => ok(await plansTogether(s)))
  const plan = plans.ok ? plans.value.find((one) => one.covered && one.issues.has(input.issue.id)) : undefined
  if (!plan) return null
  const waits = await awaitsTests(deps.judge, input)
  return waits.ok && waits.value ? plan.repo : null
}
