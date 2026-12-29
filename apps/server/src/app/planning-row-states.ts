import type { WaitCause } from '@software-factory/contract'
import {
  legacyServed,
  type Need,
  PlanChunks,
  type ServedRow,
  servedFolderRows,
} from '@software-factory/contract/plan-folder'
import { rowWarnings } from '@software-factory/contract/plan'
import {
  type BlockedRow,
  fullRef,
  type PlanOf,
  type PlanRow,
  rowStatuses,
  type RowStatus,
} from '../domains/planning/plan.ts'
import type { PlanEvent, PlanRecord, PlanRowRecord } from '../domains/planning/plan-tables.ts'
import { planStatus, type PlanStatus } from '../domains/planning/slate.ts'
import { hisHold } from '../kernel/plan-status.ts'
import type { StoredProject } from '../domains/planning/sync.ts'
import type { IssueId } from '../kernel/ids.ts'
import type { LaterSince } from '../kernel/plan-later.ts'
import { laterPlansOf } from './plan-later.ts'
import type { PlanningStores } from './planning-deps.ts'

/** The plans as stored, and each row's state: what the planning pass files from and a row file's change is read against. */

export interface PlanView {
  project: string
  sha: string | null
  error: string | null
  warnings: string[]
  /** every row's state; an open one also with what `rowStandsOf` reads */
  rows: (RowStatus & { held?: { issueState: string; plan: PlanStatus } })[]
  /** the rows as written, both layouts: `docs/plan.yaml`'s in file order, then the folder's */
  written: ServedRow[]
  /** the plan.md chunks of each plan folder that writes any, by folder name */
  chunks: Record<string, Record<string, string[]>>
  /** done rows that left the plan file: filed rows the plan no longer names whose Issue closed `done` */
  pruned: number
  /** the project files its folder rows at merge (`plan: {filing: merge}`) */
  merge: boolean
  /** the project's yaml name, the prefix its own rows may be named by */
  name: string
}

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

/** Where a plan stands on the slate; a plan.md's later wins. */
const slateStatusOf = (id: string, events: readonly PlanEvent[], later: LaterSince): PlanStatus =>
  later.has(id) ? 'later' : planStatus(events.filter((event) => event.plan === id))

/**
 * The folder rows nothing is filed for, with why: a broken row file, a plan later or closed on the slate, or one
 * paused on the owner's word (`hisHold`). A pause of an agent's own holds the filed Issues back and files them.
 */
function blockedRows(
  plans: readonly ServedPlan[],
  events: readonly PlanEvent[],
  later: LaterSince,
): Map<string, BlockedRow> {
  return new Map(
    plans.flatMap(({ project, written }) =>
      written.flatMap(({ row, plan, error }) => {
        if (plan === null) return []
        const id = `${project}/${plan}`
        const status = slateStatusOf(id, events, later)
        const stopped = status === 'paused' && hisHold(events.filter((event) => event.plan === id)) !== null
        const why =
          error !== null
            ? `broken row file: ${error}`
            : status === 'later' || status === 'closed' || stopped
              ? `plan ${id} is ${status}: its rows are not filed`
              : null
        if (why === null) return []
        // only his word, or a mend of the file, ends any of them
        const waitCause: WaitCause = {
          kind: error === null && status === 'later' ? 'later_plan' : 'your_word',
          on: [{ kind: 'plan', id, short: plan, title: plan, product: project }],
          until: null,
          by: 'you',
        }
        return [[`${project}:${row.key}`, { reason: why, waitCause }] as const]
      }),
    ),
  )
}

/** Whether a project files its folder rows at merge (`plan: {filing: merge}` in its `project.yaml`). */
const filesAtMerge = (stored: StoredProject): boolean => stored.project.plan?.filing === 'merge'

/** The open folder rows of the projects that file at merge, by `project:key`: each is filed once its file lands. */
function mergedRows(plans: readonly ServedPlan[]): Set<string> {
  return new Set(
    plans.flatMap(({ project, stored, written }) =>
      filesAtMerge(stored) ? written.flatMap((w) => (w.file ? [`${project}:${w.row.key}`] : [])) : [],
    ),
  )
}

/** Every stored plan with each row's state, derived from the Issues, the slate and the clock. Reads only. */
export async function planViews(stores: Pick<PlanningStores, 'planning' | 'reads'>, now: Date): Promise<PlanView[]> {
  const projects = await stores.planning.projects()
  const plans = await servedPlans(stores.planning)
  const filed = await stores.planning.filedRows()
  const adopted = plans.flatMap(({ plan }) =>
    plan.rows.flatMap((row) => (row.issue === undefined ? [] : [issueIdOf(row.issue)])),
  )
  const issues = await stores.reads.planIssues(adopted)
  const states = new Map([...issues].map(([id, { state }]) => [id, state]))
  const outcomes = new Map(
    [...issues].flatMap(([id, { outcome }]) => (outcome === null ? [] : [[id, outcome] as const])),
  )
  const closedAt = new Map([...issues].flatMap(([id, { closedAt: at }]) => (at === null ? [] : [[id, at] as const])))
  const pruned = new Map(plans.map(({ project, plan }) => [project, prunedOf(project, plan, filed)] as const))
  const chunks = chunksOf(await stores.planning.plans())
  const named = new Set(plans.flatMap(({ project, plan }) => plan.rows.map((row) => `${project}:${row.key}`)))
  const filedClosed = [...filed].flatMap(([ref, id]) => (named.has(ref) && states.get(id) === 'closed' ? [id] : []))
  const titles = new Map(
    plans.flatMap(({ project, plan }) =>
      plan.rows.flatMap((row) => {
        const id = filed.get(`${project}:${row.key}`)
        return id ? [[id, row.title ?? row.key] as const] : []
      }),
    ),
  )
  const filedTexts = await stores.reads.filedTextsOf(filedClosed, titles)
  const events = await stores.planning.planEvents()
  const later = await laterPlansOf(stores)
  const statuses = rowStatuses({
    plans,
    projects: new Set(projects.map((p) => p.name)),
    filed,
    states,
    outcomes,
    closedAt,
    filedTexts,
    blocked: blockedRows(plans, events, later),
    merged: mergedRows(plans),
    now,
  })
  const issueStates = await stores.reads.issueStatesOf(
    statuses.flatMap((s) => (s.state === 'open' ? (s.issue ?? []) : [])),
  )
  const planOf = new Map(
    plans.flatMap(({ project, written }) =>
      written.flatMap(({ row, plan }) =>
        plan === null ? [] : [[`${project}:${row.key}`, `${project}/${plan}`] as const],
      ),
    ),
  )
  const withHold = (status: RowStatus): PlanView['rows'][number] => {
    const issueState = status.issue === null ? undefined : issueStates.get(status.issue)
    if (status.state !== 'open' || issueState === undefined) return status
    const plan = planOf.get(`${status.project}:${status.key}`)
    return { ...status, held: { issueState, plan: plan ? slateStatusOf(plan, events, later) : 'active' } }
  }
  return plans.map(({ project, name, stored, written }) => ({
    project,
    name,
    merge: filesAtMerge(stored),
    sha: stored.planSha,
    error: stored.planError?.message ?? null,
    warnings: [
      ...stored.planWarnings,
      ...rowWarnings(
        written.flatMap((served) => (served.plan === null ? [] : [served.row])),
        Object.keys(stored.project.lanes),
      ),
    ],
    rows: statuses.filter((s) => s.project === project).map(withHold),
    written,
    chunks: chunks.get(project) ?? {},
    pruned: (pruned.get(project) ?? []).filter((id) => states.get(id) === 'closed' && outcomes.get(id) === 'done')
      .length,
  }))
}

/** The chunks of each stored plan.md that writes some, by project then plan folder; a value that does not read as chunks is none. */
function chunksOf(plans: readonly PlanRecord[]): Map<string, Record<string, Record<string, string[]>>> {
  const out = new Map<string, Record<string, Record<string, string[]>>>()
  for (const { project, plan, chunks } of plans) {
    const parsed = PlanChunks.safeParse(chunks)
    if (parsed.success) out.set(project, { ...out.get(project), [plan]: parsed.data })
  }
  return out
}

/** The filed Issues of a project's rows that its plan no longer names: the pruned rows (`docs/plan.md` "Pruning"). */
function prunedOf(project: string, plan: { rows: readonly PlanRow[] }, filed: ReadonlyMap<string, IssueId>): IssueId[] {
  const named = new Set(plan.rows.map((row) => `${project}:${row.key}`))
  return [...filed].flatMap(([ref, id]) => (ref.startsWith(`${project}:`) && !named.has(ref) ? [id] : []))
}

const issueIdOf = (n: number): IssueId => `issue_${n}` as IssueId

/** The Issue each stored row names now (the adopted one, else the one filed for it), by `project:key`: read fresh, no state derived. */
export async function namedIssues(planning: PlanningStores['planning']): Promise<Map<string, IssueId>> {
  const plans = await servedPlans(planning)
  const filed = await planning.filedRows()
  return new Map(
    plans.flatMap(({ project, plan }) =>
      plan.rows.flatMap((row) => {
        const ref = `${project}:${row.key}`
        const id = row.issue === undefined ? filed.get(ref) : issueIdOf(row.issue)
        return id ? [[ref, id] as const] : []
      }),
    ),
  )
}

/** The Issue of every row of the plans, by `project:key` (null: the row has none yet). */
export const rowIssues = (views: readonly PlanView[]): Map<string, IssueId | null> =>
  new Map(views.flatMap((view) => view.rows.map((s) => [`${s.project}:${s.key}`, s.issue] as const)))
