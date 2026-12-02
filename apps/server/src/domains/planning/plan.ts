import { PLAN_LIMITS, PLAN_SHIPPED_OUTCOMES } from '@software-factory/contract'
import { findCycle, notBeforeMs, type PlanFile, type PlanRow } from '@software-factory/contract/plan'
import { type IssueId, issueId } from '../../kernel/ids.ts'
import { type Fact, factsOf, type Sheet, sheetText } from '../../kernel/sheet.ts'

export { PlanFile, PlanRow, parsePlan } from '@software-factory/contract/plan'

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
  /** the project the row's Issue is filed in; null when the row names a project nobody knows */
  target: string | null
  /** the `after` rows that closed without shipping, for a row with `after_needs: shipped`: it waits, `held`, until the plan changes */
  heldBy: readonly HeldBy[]
}

/** A project's plan as stored. */
export interface PlanOf {
  project: string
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
  now: Date
}

const DAY_MS = 86_400_000

/** the end of an `after_days` window that began at `closedMs` */
const afterDaysEnd = (closedMs: number, days: number): number => closedMs + days * DAY_MS

const refOf = (project: string, key: string): string => `${project}:${key}`

/** `key` or `project:key`, resolved against the plan it is written in. */
const resolveRef = (project: string, ref: string): string => (ref.includes(':') ? ref : refOf(project, ref))

/**
 * Every row of every plan with its state: `done` (its Issue is closed, whatever the outcome: a stopped row releases
 * what waits for it, RS14), `open` (it has an Issue that is not closed), `filable` (no Issue yet, every `after` row
 * done, its time come) or `waiting` with the reason. A row's Issue is the adopted `issue`, else the one filed for it.
 * A row with `after_needs: shipped` is instead held (`waiting`, reason `held: …`, `heldBy` set) while any `after` row
 * closed without shipping (`dropped`, `cancelled`): only a plan change, or that Issue reopening, releases it.
 * A cycle across plans (a row waiting, through other projects' rows, for itself) keeps every row in it waiting.
 */
export function rowStatuses(facts: PlanFacts): RowStatus[] {
  const rows = new Map<string, { project: string; row: PlanRow }>()
  for (const { project, plan } of facts.plans)
    for (const row of plan.rows) rows.set(refOf(project, row.key), { project, row })

  const issueOf = (ref: string): IssueId | null => {
    const entry = rows.get(ref)
    if (!entry) return null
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
    const status = (state: RowState, reason: string | null = null): RowStatus => ({
      project,
      key: row.key,
      state,
      issue: id,
      reason,
      target: known ? target : null,
      heldBy: state === 'waiting' ? heldBy : [],
    })
    if (doneRows.has(ref)) {
      out.push(status('done'))
      continue
    }
    if (id) {
      out.push(facts.states.has(id) ? status('open') : status('waiting', `Issue ${id} does not exist`))
      continue
    }
    if (inCycle.has(ref)) {
      out.push(status('waiting', `cycle: ${(cycle ?? []).join(' -> ')}`))
      continue
    }
    const unmet = (row.after ?? []).map((on) => resolveRef(project, on)).filter((on) => !doneRows.has(on))
    let reason: string | null = null
    if (heldBy.length > 0) {
      reason = `held: ${heldBy.map((h) => `${h.row} (${h.issue} closed ${h.outcome})`).join(', ')}; after_needs shipped, so the row waits for a plan change`
    } else if (unmet.length > 0) {
      reason = `after ${unmet.map((on) => (rows.has(on) ? on : `${on} (no such row)`)).join(', ')}`
    } else if (
      row.after_days !== undefined &&
      afterDaysEnd(latestClose(row, project), row.after_days) > facts.now.getTime()
    ) {
      const closed = latestClose(row, project)
      reason = `after_days ${row.after_days}: closed ${new Date(closed).toISOString()}, until ${new Date(afterDaysEnd(closed, row.after_days)).toISOString()}`
    } else if (row.not_before !== undefined && facts.now.getTime() < notBeforeMs(row.not_before)) {
      reason = `not before ${row.not_before}`
    } else if (!known) {
      reason = `unknown project ${target}`
    }
    out.push(reason === null ? status('filable') : status('waiting', reason))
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
    plans.flatMap(({ project: of, plan }) =>
      plan.rows.flatMap((row) =>
        stateOf.get(refOf(of, row.key)) === 'done' ? [] : (row.after ?? []).map((on) => resolveRef(of, on)),
      ),
    ),
  )
  return statuses
    .filter((s) => s.project === project && s.state === 'done' && !needed.has(refOf(project, s.key)))
    .map((s) => s.key)
}

/** The rows a pass files, in plan order. */
export const filable = (statuses: readonly RowStatus[]): RowStatus[] => statuses.filter((s) => s.state === 'filable')

const rowFacts = (row: PlanRow): Fact[] => factsOf(row.facts ?? {})

/** The first line of the note that carries a row's facts at filing; `factsChangeHead` is that of a later one. */
export const factsHead = (row: string): string => `Plan row ${row}.`
export const factsChangeHead = (row: string): string => `Plan row ${row} changed.`

/** The Issue's facts as its first note keeps them: the row's head, then `why: …` lines (`sheetText`). */
export const rowSheet = (row: PlanRow): Sheet => ({ body: factsHead(row.key), facts: rowFacts(row) })
export const factsNote = (row: PlanRow): string => sheetText(rowSheet(row))

/**
 * The note that tells a lead which facts of its row changed since the notes it already holds (`sent`: the texts of the
 * row's facts notes, oldest first), or null when none did. A fact counts as changed when the latest note that named it
 * does not carry its current line, so a value changed back is sent again; a fact the row dropped is not mentioned.
 */
export function changedFactsSheet(row: PlanRow, sent: readonly string[]): Sheet | null {
  const changed = rowFacts(row).filter(({ name, value }) => {
    const last = sent.findLast((text) => text.includes(`\n${name}: `))
    return last === undefined || !`${last}\n`.includes(`\n${name}: ${value}\n`)
  })
  return changed.length === 0 ? null : { body: factsChangeHead(row.key), facts: changed }
}
