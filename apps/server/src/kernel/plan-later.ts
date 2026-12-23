import { isReadRow, PlanLater, type PlanRowFile } from '@software-factory/contract/plan-folder'

/**
 * Which plans are later: the first phase of a plan, derived on every look from the `later` block of its plan.md and never
 * stored. The one rule of the slate, the filing guard and the reads; `app/plan-later.ts` and `read/plan-later.ts` load its facts.
 */

/** The plans in phase later, each with when its plan.md was last read. */
export type LaterSince = ReadonlyMap<string, Date>

interface LaterPlan {
  id: string
  /** the plan.md's later block as stored; null: none */
  later: unknown
  syncedAt: Date
}

/** The plans a block waits for; a block that does not parse names none, so its plan stays later. */
const afterOf = (block: unknown): readonly string[] => PlanLater.safeParse(block).data?.after ?? []

/**
 * A plan with a block is later until the block leaves its plan.md. One that names `after` plans is released once each of
 * them is stored, not later itself, and closed or without an open build; plans that wait for each other stay later. A
 * closed plan is never later.
 */
export function laterPlans(input: {
  plans: readonly LaterPlan[]
  /** the plans whose events fold to closed */
  closed: ReadonlySet<string>
  /** the open builds of each plan that has any (`openBuildsOf`) */
  openBuilds: ReadonlyMap<string, number>
}): LaterSince {
  const { closed, openBuilds } = input
  const stored = new Set(input.plans.map((plan) => plan.id))
  const blocked = input.plans.filter((plan) => plan.later !== null && !closed.has(plan.id))
  const later = new Map(blocked.map((plan) => [plan.id, plan.syncedAt]))
  const built = (id: string): boolean =>
    stored.has(id) && !later.has(id) && (closed.has(id) || (openBuilds.get(id) ?? 0) === 0)
  // every round releases at least one plan or ends, so a chain opens link by link and a cycle never does
  for (let before = -1; before !== later.size;) {
    before = later.size
    for (const { id, later: block } of blocked) {
      const after = afterOf(block)
      if (after.length > 0 && after.every(built)) later.delete(id)
    }
  }
  return later
}

/** How many open builds each plan has: its open row files that parse, are no read row and whose Issue has not closed. */
export function openBuildsOf(
  rows: readonly {
    project: string
    key: string
    plan: string
    open: boolean
    head: unknown
    parseError: string | null
  }[],
  /** the rows whose Issue closed, as `project:key` */
  closedRows: ReadonlySet<string>,
): Map<string, number> {
  const builds = new Map<string, number>()
  for (const { project, key, plan, open, head, parseError } of rows) {
    if (!open || parseError !== null || closedRows.has(`${project}:${key}`)) continue
    if (isReadRow((head ?? undefined) as PlanRowFile | undefined)) continue
    const id = `${project}/${plan}`
    builds.set(id, (builds.get(id) ?? 0) + 1)
  }
  return builds
}
