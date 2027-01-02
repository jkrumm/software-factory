import { legacyServed, type Need, type ServedRow, servedFolderRows } from '@software-factory/contract/plan-folder'
import { fullRef, type PlanOf } from '../domains/planning/plan.ts'
import type { PlanRowRecord } from '../domains/planning/plan-tables.ts'
import type { StoredProject } from '../domains/planning/sync.ts'
import type { PlanningStores } from './planning-deps.ts'

/** The plan rows of every project as written, whichever layout they are in, before any state is read. */

/** A project with a plan in either layout, and its rows as written. */
export type ServedPlan = PlanOf & { stored: StoredProject; written: ServedRow[] }

/** Every project that has a plan: a `docs/plan.yaml` (or the error of one), or rows in a plan folder. */
export async function servedPlans(planning: PlanningStores['planning']): Promise<ServedPlan[]> {
  const folder = await planning.planRows()
  const projects = await planning.projects()
  const plans = projects.flatMap((stored) => {
    const legacy = stored.plan?.rows ?? []
    const written = [
      ...legacyServed(legacy),
      ...servedFolderRows(
        folder.filter((row) => row.project === stored.name),
        new Set(legacy.map((row) => row.key)),
      ),
    ]
    if (!stored.plan && !stored.planError && written.length === 0) return []
    const plan = { version: 1 as const, rows: written.map((served) => served.row) }
    return [{ project: stored.name, name: stored.project.name, plan, stored, written }]
  })
  return throughSplits(plans, splitsOf(projects, folder, plans))
}

/**
 * The rows a split replaced: a key no plan names any more, with the rows whose `supersedes` names it (open or in
 * `done/`, so a replacement that closed still counts), both as `project:key`.
 */
export function splitsOf(
  projects: readonly StoredProject[],
  folder: readonly PlanRowRecord[],
  plans: readonly Pick<ServedPlan, 'project' | 'written'>[],
): Map<string, string[]> {
  const named = new Set(plans.flatMap(({ project, written }) => written.map((w) => `${project}:${w.row.key}`)))
  const splits = new Map<string, string[]>()
  for (const row of folder) {
    const project = projects.find((p) => p.name === row.project)
    const own = `${row.project}:${row.key}`
    if (!project || !named.has(own)) continue
    for (const old of (row.head as { supersedes?: string[] } | null)?.supersedes ?? []) {
      const ref = fullRef(project, old)
      if (!named.has(ref)) splits.set(ref, [...(splits.get(ref) ?? []), own])
    }
  }
  return splits
}

/** Every wait on a replaced row reads as a wait on each row that replaced it, in the row and in its file. */
function throughSplits(plans: ServedPlan[], splits: ReadonlyMap<string, string[]>): ServedPlan[] {
  if (splits.size === 0) return plans
  return plans.map((served) => {
    const through = (ref: string): string[] => splits.get(fullRef(served.stored, ref)) ?? [ref]
    const written = served.written.map(({ row, file, ...rest }) => ({
      ...rest,
      row: row.after ? { ...row, after: row.after.flatMap(through) } : row,
      ...(file
        ? {
            file: {
              ...file,
              ...(file.after ? { after: file.after.flatMap(through) } : {}),
              ...(file.needs
                ? {
                    needs: file.needs.flatMap((need): Need[] =>
                      typeof need === 'string' ? through(need) : through(need.row).map((row) => ({ ...need, row })),
                    ),
                  }
                : {}),
            },
          }
        : {}),
    }))
    return { ...served, written, plan: { ...served.plan, rows: written.map((w) => w.row) } }
  })
}
