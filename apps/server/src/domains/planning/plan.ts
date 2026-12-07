import { PLAN_LIMITS, PLAN_SHIPPED_OUTCOMES } from '@software-factory/contract'
import { findCycle, notBeforeMs, type PlanFile, type PlanRow } from '@software-factory/contract/plan'
import { type IssueId, issueId, issueNumber } from '../../kernel/ids.ts'
import { type FiledText, reusesKey, storedRef } from '../../kernel/row-facts.ts'

export { PlanFile, PlanRow, parsePlan } from '@software-factory/contract/plan'
export {
  changedFactsSheet,
  type FiledText,
  factsHead,
  factsNote,
  factsNotesOf,
  rowSheet,
} from '../../kernel/row-facts.ts'

/** `docs/plan.yaml` is read from the default branch like `project.yaml`; a larger file is a broken plan. */
export const MAX_PLAN_BYTES = PLAN_LIMITS.maxBytes

const ROW_STATES = ['done', 'open', 'filable', 'waiting'] as const
export type RowState = (typeof ROW_STATES)[number]

/** How an Issue closes when it shipped: what an `after_needs: shipped` row requires of every row it waits for. */
const SHIPPED_OUTCOMES: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** An `after` row that closed without shipping, and so holds a row that needs it shipped. */
export interface HeldBy {
  /** the `after` row, `project:key` */
  row: string
  issue: IssueId
  outcome: string
}

/** One row as the factory sees it now (derived at read, never stored). */
export interface RowStatus {
  project: string
  key: string
  state: RowState
  /** the row's Issue, once there is one */
  issue: IssueId | null
  /** why a `waiting` row waits */
  reason: string | null
  /** how a `done` row's Issue closed (`done`, `healed`, `dropped`, `cancelled`, `shipped_elsewhere`); null for any other row, or when the outcome was not read */
  outcome: string | null
  /** the project the row's Issue is filed in; null when the row names a project nobody knows */
  target: string | null
  /** the `after` rows that closed without shipping, for a row with `after_needs: shipped`: it waits, `held`, until the plan changes */
  heldBy: readonly HeldBy[]
  /** when a time alone releases a `waiting` row (`after_days` or `not_before`); absent where a row, not the clock, holds it */
  releaseAt?: Date
}

/** A project's plan as stored. */
export interface PlanOf {
  /** the storage name: a row's ref is `project:key` with it */
  project: string
  /** the project's yaml name, the prefix its own rows may be named by (`x:b` in a project stored as `x~<hash>`) */
  name: string
  plan: PlanFile
}

/** What the statuses are derived from, passed in so the rule stays pure. */
export interface PlanFacts {
  plans: readonly PlanOf[]
  /** the projects the factory knows by name */
  projects: ReadonlySet<string>
  /** the Issue each filed row became: `project:key` → Issue */
  filed: ReadonlyMap<string, IssueId>
  /** the state of every Issue a row names */
  states: ReadonlyMap<IssueId, 'closed' | 'open'>
  /** how each closed Issue a row names closed (`done`, `healed`, `dropped`, `cancelled`, or `shipped_elsewhere` for one cancelled as shipped outside the factory) */
  outcomes: ReadonlyMap<IssueId, string>
  /** when each closed Issue a row names closed */
  closedAt: ReadonlyMap<IssueId, Date>
  /** what each closed Issue a filed row names was filed with */
  filedTexts: ReadonlyMap<IssueId, FiledText>
  /** rows nothing is filed for, by `project:key`, with why: a broken row file, a shelved or closed plan */
  blocked?: ReadonlyMap<string, string>
  now: Date
}

const DAY_MS = 86_400_000

/** the end of an `after_days` window that began at `closedMs` */
const afterDaysEnd = (closedMs: number, days: number): number => closedMs + days * DAY_MS

const refOf = (project: string, key: string): string => `${project}:${key}`

/** `key` or `project:key`, resolved against the plan it is written in. */
const resolveRef = (project: string, ref: string): string => (ref.includes(':') ? ref : refOf(project, ref))

/** The plan's `after` refs with its own yaml name read as its storage name, so a row has one ref whichever way it is named. */
const storedRefs = ({ project, name, plan }: PlanOf): PlanOf => {
  const asStored = (on: string): string => storedRef(project, name, on)
  return {
    project,
    name,
    plan: { ...plan, rows: plan.rows.map((row) => (row.after ? { ...row, after: row.after.map(asStored) } : row)) },
  }
}

/**
 * Every row of every plan with its state: `done` (its Issue is closed, whatever the outcome: a stopped row releases
 * what waits for it, RS14), `open` (it has an Issue that is not closed), `filable` (no Issue yet, every `after` row
 * done, its time come) or `waiting` with the reason. A row's Issue is the adopted `issue`, else the one filed for it.
 * A row with `after_needs: shipped` is instead held (`waiting`, reason `held: …`, `heldBy` set) while any `after` row
 * closed without shipping (`dropped`, `cancelled`): only a plan change, or that Issue reopening, releases it.
 * A row whose key was filed for another row that has closed (`reusesKey`) has no Issue: it is `waiting`, reason `key
 * reused: …`, and releases nothing.
 * A cycle across plans (a row waiting, through other projects' rows, for itself) keeps every row in it waiting.
 */
export function rowStatuses(facts: PlanFacts): RowStatus[] {
  const rows = new Map<string, { project: string; row: PlanRow }>()
  for (const { project, plan } of facts.plans.map(storedRefs))
    for (const row of plan.rows) rows.set(refOf(project, row.key), { project, row })

  const reused = new Map<string, IssueId>()
  for (const [ref, { row }] of rows) {
    const id = facts.filed.get(ref)
    const text = id && facts.states.get(id) === 'closed' ? facts.filedTexts.get(id) : undefined
    if (id && text && reusesKey(row, text)) reused.set(ref, id)
  }

  const issueOf = (ref: string): IssueId | null => {
    const entry = rows.get(ref)
    if (!entry || reused.has(ref)) return null
    return entry.row.issue === undefined ? (facts.filed.get(ref) ?? null) : issueId(entry.row.issue)
  }
  const doneRows = new Set<string>()
  for (const ref of rows.keys()) {
    const id = issueOf(ref)
    if (id && facts.states.get(id) === 'closed') doneRows.add(ref)
  }

  const edges = new Map<string, string[]>()
  for (const [ref, { project, row }] of rows)
    edges.set(
      ref,
      (row.after ?? []).map((on) => resolveRef(project, on)),
    )
  const cycle = findCycle(edges)
  const inCycle = new Set(cycle)

  /** the latest close among a row's `after` rows; 0 where none is known (an unknown close time never holds a row) */
  const latestClose = (row: PlanRow, project: string): number =>
    Math.max(
      0,
      ...(row.after ?? []).map((on) => {
        const id = issueOf(resolveRef(project, on))
        return id ? (facts.closedAt.get(id)?.getTime() ?? 0) : 0
      }),
    )

  const out: RowStatus[] = []
  for (const [ref, { project, row }] of rows) {
    const id = issueOf(ref)
    const target = row.repo ?? project
    const known = facts.projects.has(target)
    const heldBy: HeldBy[] =
      row.after_needs === 'shipped' && !id
        ? (row.after ?? []).flatMap((on) => {
            const ref = resolveRef(project, on)
            const dep = issueOf(ref)
            const outcome = dep ? facts.outcomes.get(dep) : undefined
            return dep && outcome !== undefined && !SHIPPED_OUTCOMES.has(outcome)
              ? [{ row: ref, issue: dep, outcome }]
              : []
          })
        : []
    const status = (state: RowState, reason: string | null = null, releaseAt?: Date): RowStatus => ({
      project,
      key: row.key,
      state,
      issue: id,
      reason,
      outcome: state === 'done' && id ? (facts.outcomes.get(id) ?? null) : null,
      target: known ? target : null,
      heldBy: state === 'waiting' ? heldBy : [],
      ...(releaseAt ? { releaseAt } : {}),
    })
    if (doneRows.has(ref)) {
      out.push(status('done'))
      continue
    }
    if (id) {
      out.push(facts.states.has(id) ? status('open') : status('waiting', `Issue ${id} does not exist`))
      continue
    }
    const earlier = reused.get(ref)
    if (earlier) {
      const n = issueNumber(earlier)
      out.push(
        status(
          'waiting',
          `key reused: ${row.key} was filed as ${earlier}, now closed, with another title and other facts; give this row a new key (or, if it is that Issue's row, adopt it: key and issue: ${n})`,
        ),
      )
      continue
    }
    const blocked = facts.blocked?.get(ref)
    if (blocked !== undefined) {
      out.push(status('waiting', blocked))
      continue
    }
    if (inCycle.has(ref)) {
      out.push(status('waiting', `cycle: ${(cycle ?? []).join(' -> ')}`))
      continue
    }
    const unmet = (row.after ?? []).map((on) => resolveRef(project, on)).filter((on) => !doneRows.has(on))
    let reason: string | null = null
    let releaseAt: Date | undefined
    if (heldBy.length > 0) {
      reason = `held: ${heldBy.map((h) => `${h.row} (${h.issue} closed ${h.outcome})`).join(', ')}; after_needs shipped, so the row waits for a plan change`
    } else if (unmet.length > 0) {
      reason = `after ${unmet.map((on) => (rows.has(on) ? on : `${on} (no such row)`)).join(', ')}`
    } else if (
      row.after_days !== undefined &&
      afterDaysEnd(latestClose(row, project), row.after_days) > facts.now.getTime()
    ) {
      const closed = latestClose(row, project)
      releaseAt = new Date(afterDaysEnd(closed, row.after_days))
      reason = `after_days ${row.after_days}: closed ${new Date(closed).toISOString()}, until ${releaseAt.toISOString()}`
    } else if (row.not_before !== undefined && facts.now.getTime() < notBeforeMs(row.not_before)) {
      releaseAt = new Date(notBeforeMs(row.not_before))
      reason = `not before ${row.not_before}`
    } else if (!known) {
      reason = `unknown project ${target}`
    }
    out.push(reason === null ? status('filable') : status('waiting', reason, releaseAt))
  }
  return out
}

/**
 * The done rows of one project's plan that "Pruning" (docs/plan.md) says to delete: every `done` row but those an open or
 * waiting row of any plan names in `after` (that one stays as a stub). `statuses` are `rowStatuses` of the same `plans`.
 */
export function unneededDoneRows(project: string, plans: readonly PlanOf[], statuses: readonly RowStatus[]): string[] {
  const stateOf = new Map(statuses.map((status) => [refOf(status.project, status.key), status.state]))
  const needed = new Set(
    plans
      .map(storedRefs)
      .flatMap(({ project: of, plan }) =>
        plan.rows.flatMap((row) =>
          stateOf.get(refOf(of, row.key)) === 'done' ? [] : (row.after ?? []).map((on) => resolveRef(of, on)),
        ),
      ),
  )
  return statuses
    .filter((s) => s.project === project && s.state === 'done' && !needed.has(refOf(project, s.key)))
    .map((s) => s.key)
}

/** A held row (`heldBy`) that rows not yet done wait for: its holds, and those rows (`project:key`). */
export interface BlockingHold {
  row: string
  heldBy: string[]
  blocks: string[]
}

/**
 * The held rows of one project's plan that rows not yet done wait for: a hold no one is told of blocks every row behind it
 * until a plan change. `statuses` are `rowStatuses` of the same `plans`.
 */
export function blockingHolds(
  project: string,
  plans: readonly PlanOf[],
  statuses: readonly RowStatus[],
): BlockingHold[] {
  const stateOf = new Map(statuses.map((status) => [refOf(status.project, status.key), status.state]))
  const dependents = new Map<string, string[]>()
  for (const { project: of, plan } of plans.map(storedRefs))
    for (const row of plan.rows) {
      const ref = refOf(of, row.key)
      if (stateOf.get(ref) === 'done') continue
      for (const on of row.after ?? []) {
        const blocked = resolveRef(of, on)
        dependents.set(blocked, [...(dependents.get(blocked) ?? []), ref])
      }
    }
  return statuses
    .filter(
      (s) =>
        s.project === project &&
        s.state === 'waiting' &&
        s.heldBy.length > 0 &&
        dependents.has(refOf(s.project, s.key)),
    )
    .map((s) => ({
      row: s.key,
      heldBy: s.heldBy.map((h) => `${h.row} (${h.issue} closed ${h.outcome})`),
      blocks: [...new Set(dependents.get(refOf(s.project, s.key)))].sort(),
    }))
}

/** The rows a pass files, in plan order. */
export const filable = (statuses: readonly RowStatus[]): RowStatus[] => statuses.filter((s) => s.state === 'filable')
