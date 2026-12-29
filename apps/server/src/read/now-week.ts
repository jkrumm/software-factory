import { NOW_WEEK_ROWS, type NowUndertaking, type NowWeek } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { plansRead } from './horizon.ts'
import { projectOfRef, readInitiatives } from './later-plans.ts'
import { type PlanCounts, readGroupCounts } from './plan-group.ts'
import { issuePlanOf, planRowsFiled } from './plan-rows.ts'
import { readRowSources } from './row-sources.ts'
import { loadProjects } from './project-page.ts'
import { readProductsFile } from './roadmap.ts'
import { shippedSince } from './ship-split.ts'
import { storedPlanName } from './short-name.ts'

/**
 * "The week" of `GET /v1/now`: what shipped since `from` by undertaking (a group of plans, else a plan), so that the rows,
 * the rest, upkeep and the work repos add up to what shipped. A work repo's Issues are counted and never named. Read-only SQL.
 */

/** One plan's part in the stretch. */
export interface WeekPlan {
  plan: string
  name: string
  outcome: string | null
  /** the initiative that names it */
  group: string | null
  /** null: no row or Issue is stored */
  counts: PlanCounts | undefined
  /** the owner closed it: an open row of it is not built */
  closed: boolean
  /** its first Issue filed */
  filedAt: Date | null
}

export interface WeekFacts {
  from: Date
  to: Date
  /** every Issue shipped since `from` of a project the factory knows: its plan, else null; `work`: a work repo's */
  shipped: readonly { plan: string | null; work: boolean }[]
  /** the plans with a ship, and every other plan of their groups */
  plans: readonly WeekPlan[]
  groups: readonly { id: string; name: string; outcome: string }[]
}

// as the roadmap's group line has it (memberState): a plan with nothing to count is not over, closed or not
const isOver = (plan: WeekPlan): boolean => plan.counts !== undefined && (plan.closed || !plan.counts.open)

const latest = (dates: readonly (Date | null)[]): Date | null =>
  dates.reduce<Date | null>((best, at) => (at !== null && (best === null || at > best) ? at : best), null)

export function weekOf({ from, to, shipped, plans, groups }: WeekFacts): NowWeek {
  const shippedBy = new Map<string, number>()
  let upkeep = 0
  let work = 0
  const known = new Set(plans.map((plan) => plan.plan))
  for (const issue of shipped) {
    if (issue.work) work++
    else if (issue.plan === null || !known.has(issue.plan)) upkeep++
    else shippedBy.set(issue.plan, (shippedBy.get(issue.plan) ?? 0) + 1)
  }

  const members = Map.groupBy(plans, (plan) => plan.group ?? plan.plan)
  const rows = [...members].flatMap(([id, mine]): NowUndertaking[] => {
    const count = mine.reduce((sum, plan) => sum + (shippedBy.get(plan.plan) ?? 0), 0)
    if (count === 0) return []
    const group = groups.find((one) => one.id === id)
    const [first] = mine
    if (!first) return []
    const over = mine.every(isOver)
    const at = over ? latest(mine.map((plan) => plan.counts?.at ?? null)) : null
    const filed = mine.flatMap((plan) => (plan.filedAt ? [plan.filedAt.getTime()] : []))
    const began = filed.length > 0 ? Math.min(...filed) : from.getTime()
    return [
      {
        id,
        group: group !== undefined,
        name: group?.name ?? first.name,
        built: mine.reduce((sum, plan) => sum + (plan.counts?.built ?? 0), 0),
        total: mine.reduce((sum, plan) => sum + (plan.counts?.total ?? 0), 0),
        shipped: count,
        from: new Date(Math.min(Math.max(began, from.getTime()), to.getTime())).toISOString(),
        overAt: at?.toISOString() ?? null,
        closing: at === null ? null : (group?.outcome ?? first.outcome)?.split('\n')[0] || null,
      },
    ]
  })
  rows.sort((a, b) => b.built - a.built || b.shipped - a.shipped || a.name.localeCompare(b.name, 'en'))
  const rest = rows.slice(NOW_WEEK_ROWS)
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    shipped: shipped.length,
    plansDone: plans.filter((plan) => shippedBy.has(plan.plan) && isOver(plan)).length,
    undertakings: rows.slice(0, NOW_WEEK_ROWS),
    more: rest.length === 0 ? null : { count: rest.length, shipped: rest.reduce((sum, row) => sum + row.shipped, 0) },
    upkeep,
    work,
  }
}

const PlanRow = z.object({
  id: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  outcome: z.string().nullable(),
})
const FiledRow = z.object({ issue_id: z.string(), at: z.date() })

export async function readWeek(
  sql: SQL,
  input: {
    now: Date
    from: Date
    productsFile: string
    /** the product of a repo, '' for a work repo's, null for no project: the rule the headline counts by */
    rowOf: (repo: string) => string | null
    /** keeps the plan rows, the costly read that moves slowly (`NowSources.slow`); ships are always read anew */
    slow?: <T>(key: string, read: () => Promise<T>) => Promise<T>
  },
): Promise<NowWeek> {
  const { now, from, rowOf, slow = (_key, read) => read() } = input
  const [read, shared, projects, initiatives, closedShipped, planRows] = await Promise.all([
    readProductsFile(input.productsFile).then((productsFile) => plansRead(sql, { now, productsFile })),
    slow('row-sources', () => readRowSources(sql, now)),
    loadProjects(sql),
    readInitiatives(sql),
    shippedSince(sql, from),
    sql`SELECT id, title, name, outcome FROM factory.plans` as Promise<unknown[]>,
  ])
  // a work project's initiative and plans are named nowhere
  const workProjects = new Set(projects.filter((project) => project.work).map((project) => project.name))
  const groups = initiatives
    .filter((one) => !workProjects.has(one.project))
    .map((one) => ({ ...one, plans: one.plans.filter((ref) => !workProjects.has(projectOfRef(ref))) }))
  const allPlans = [...new Set([...read.plans.map((plan) => plan.id), ...read.issues.map((issue) => issue.plan)])]
  const planOf = issuePlanOf(read.issues, planRowsFiled(shared, allPlans))

  const shipped = closedShipped.flatMap((issue) => {
    const row = rowOf(issue.repo)
    if (row === null) return []
    return [{ plan: row === '' ? null : (planOf.get(issue.id) ?? null), work: row === '' }]
  })
  const groupOfPlan = new Map(groups.flatMap((one) => one.plans.map((plan) => [plan, one.id] as const)))
  const touched = new Set(shipped.flatMap((issue) => (issue.plan === null ? [] : [issue.plan])))
  const touchedGroups = new Set([...touched].flatMap((plan) => groupOfPlan.get(plan) ?? []))
  const wanted = [
    ...new Set([...touched, ...groups.flatMap((one) => (touchedGroups.has(one.id) ? one.plans : []))]),
  ].filter((plan) => !workProjects.has(projectOfRef(plan)))
  const issues = [...planOf].map(([id, plan]) => ({ id, plan }))
  const counts = await readGroupCounts(sql, { plans: wanted, issues, shared, projects })
  const wantedIds = issues.filter((issue) => wanted.includes(issue.plan)).map((issue) => issue.id)
  const filedRows: unknown[] =
    wantedIds.length === 0
      ? []
      : await sql`SELECT issue_id, min(at) AS at FROM factory.issue_events
          WHERE kind = 'filed' AND issue_id IN ${sql(wantedIds)} GROUP BY issue_id`
  const filedAt = new Map(filedRows.map((raw) => FiledRow.parse(raw)).map((row) => [row.issue_id, row.at] as const))
  const first = new Map<string, Date>()
  for (const issue of issues) {
    const at = filedAt.get(issue.id)
    const seen = first.get(issue.plan)
    if (at && (!seen || at < seen)) first.set(issue.plan, at)
  }
  const stored = new Map(planRows.map((raw) => PlanRow.parse(raw)).map((row) => [row.id, row] as const))

  return weekOf({
    from,
    to: now,
    shipped,
    groups,
    plans: wanted.map((plan): WeekPlan => {
      const row = stored.get(plan)
      return {
        plan,
        // a project's plan.yaml is named by its project
        name: plan.endsWith('/plan.yaml') ? projectOfRef(plan) : storedPlanName(plan, row),
        outcome: row?.outcome ?? null,
        group: groupOfPlan.get(plan) ?? null,
        counts: counts.get(plan),
        closed: read.closed.has(plan),
        filedAt: first.get(plan) ?? null,
      }
    }),
  })
}
