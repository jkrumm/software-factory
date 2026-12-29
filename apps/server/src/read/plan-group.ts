import {
  type PlanGroupCard,
  type PlanClosingCard,
  PLAN_SHIPPED_OUTCOMES,
  PLAN_STEP_KINDS,
  type PlanStep,
  type PlanRoadmapEntry,
  type PlanRoadmapInitiative,
} from '@software-factory/contract'
import { type FolderRow, isReadRow } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import { type GroupPlanState, groupStateOf } from '../kernel/plan-state.ts'
import { projectOf } from '../kernel/project-of.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { planRowsFiled, type RowSources } from './plan-rows.ts'

/**
 * A group of plans (an initiative) as one: each of its plans with its state and build rows, the state of the whole
 * (`groupStateOf`) and, once over, one card of the cards of its plans. `readGroupCounts` is the one read: the rows and
 * closes of the plans however long ago they finished. Read-only SQL.
 */

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** Steps as a plan's bar draws them: by kind, then by key. */
export const inStepOrder = (steps: readonly PlanStep[]): PlanStep[] =>
  steps.toSorted(
    (a, b) =>
      PLAN_STEP_KINDS.indexOf(a.kind) - PLAN_STEP_KINDS.indexOf(b.kind) ||
      (a.key ?? '').localeCompare(b.key ?? '', 'en'),
  )

/** The build rows of one plan and its last close; `open`: a row or Issue of it is not closed. */
export interface PlanCounts {
  built: number
  total: number
  /** `total` steps; one not closed reads as `cannot_yet`, as no chain is read here */
  steps: PlanStep[]
  at: Date | null
  open: boolean
}

const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  open: z.boolean(),
  outcome: z.string().nullable(),
  at: z.date().nullable(),
})

/**
 * The counts of each plan given that holds a row or an Issue (a work repo's left out): its build rows by their Issue's state where they have one,
 * else by where the file lies (a row closed without shipping is left out); a plan with no row file counts its Issues.
 */
export async function readGroupCounts(
  sql: SQL,
  input: {
    plans: readonly string[]
    issues: readonly { id: string; plan: string }[]
    shared: RowSources
    projects: readonly { name: string; repo: string; work: boolean }[]
  },
): Promise<Map<string, PlanCounts>> {
  const rows = planRowsFiled(input.shared, input.plans).map(({ plan, key, open, issue, head }) => ({
    plan,
    key: key as string | null,
    open,
    issue,
    measures: isReadRow((head ?? undefined) as FolderRow['row'] | undefined),
  }))
  const wanted = new Set(input.plans)
  const withRows = new Set(rows.map((row) => row.plan))
  const loose = input.issues.filter((issue) => wanted.has(issue.plan) && !withRows.has(issue.plan))
  const all = [...rows, ...loose.map(({ id, plan }) => ({ plan, key: null, open: true, issue: id, measures: false }))]
  const ids = [...new Set(all.flatMap((row) => row.issue ?? []))]
  const found: unknown[] =
    ids.length === 0
      ? []
      : await sql`
          SELECT i.id, i.repo, i.state <> 'closed' AS open, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome,
            (SELECT max(e.at) FROM factory.issue_events e
              WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'closed') AS at
          FROM factory.issues i WHERE i.id IN ${sql(ids)}`
  const issues = new Map(found.map((raw) => IssueRow.parse(raw)).map((row) => [row.id, row] as const))
  // a row built in a work repo goes with its Issue, as on the closing card
  const hidden = new Set(
    [...issues.values()].flatMap((issue) => (projectOf(input.projects, issue.repo)?.work ? [issue.id] : [])),
  )
  // a plan all of whose rows are hidden still holds rows: it is over with none counted, not a plan nobody wrote
  const out = new Map(
    all.map((row): [string, PlanCounts] => [row.plan, { built: 0, total: 0, steps: [], at: null, open: false }]),
  )
  for (const row of all) {
    const counts = out.get(row.plan)
    if (!counts || (row.issue !== null && hidden.has(row.issue))) continue
    const issue = row.issue === null ? undefined : issues.get(row.issue)
    const open = issue?.open ?? row.open
    if (open) counts.open = true
    else if (issue?.at && (counts.at === null || issue.at > counts.at)) counts.at = issue.at
    const outcome = issue?.outcome ?? null
    const stopped = !open && outcome !== null && !SHIPPED.has(outcome)
    if (row.measures || stopped) continue
    counts.total++
    if (!open) counts.built++
    counts.steps.push({
      key: row.key,
      issue: row.issue === null ? null : Number(row.issue.replace('issue_', '')),
      kind: open ? 'cannot_yet' : 'shipped',
    })
  }
  for (const counts of out.values()) counts.steps = inStepOrder(counts.steps)
  return out
}

/** What a group needs of one of its plans beside the answer's entries and later plans. */
export interface GroupMember {
  counts: PlanCounts | undefined
  /** the owner closed the plan: its open rows are not built */
  closed: boolean
  card: PlanClosingCard | undefined
}

type GroupPlan = PlanRoadmapInitiative['plans'][number]

const dateOf = (iso: string | null): Date | null => (iso === null ? null : new Date(iso))

/** One plan of a group: an entry says its own, a later one is later, else its rows do. */
function memberState(
  plan: Pick<GroupPlan, 'plan' | 'phase'>,
  input: { entry: Omit<PlanRoadmapEntry, 'initiative'> | undefined; member: GroupMember | undefined },
): GroupPlanState {
  const { entry, member } = input
  const counts = member?.counts
  const rows = { built: counts?.built ?? 0, total: counts?.total ?? 0, at: counts?.at ?? null }
  const still = { holder: null, since: null, until: null }
  if (entry) {
    const { now, built, buildTotal } = entry
    // a drained plan is phase paused while its rows still read as building: it is later, as a paused one
    const paused = entry.phase === 'paused'
    return {
      state: paused ? 'later' : now.state,
      holder: now.holder,
      since: dateOf(now.since),
      until: dateOf(now.until),
      built,
      total: buildTotal,
      at: rows.at,
    }
  }
  if (plan.phase === 'later' || !counts) return { ...still, ...rows, state: 'later' }
  return { ...still, ...rows, state: counts.open && !member.closed ? 'later' : 'over' }
}

/** One card of the cards of the plans: the worst verdict, the plans that need a look, the rest counted. */
function groupCardOf(
  plans: readonly { plan: string; name: string; card: PlanClosingCard | undefined }[],
): PlanGroupCard {
  const cards = plans.flatMap(({ plan, name, card }) => (card ? [{ plan, name, card }] : []))
  const has = (verdict: PlanClosingCard['verdict']): boolean => cards.some((one) => one.card.verdict === verdict)
  const listed = cards.filter(
    ({ card }) => card.verdict === 'missed' || card.verdict === 'unclear' || card.left.length > 0,
  )
  return {
    verdict: has('missed') ? 'missed' : has('unclear') ? 'unclear' : 'met',
    plans: listed,
    rest: plans.length - listed.length,
  }
}

/** The group as the answer holds it. */
export function groupOf(
  initiative: Pick<PlanRoadmapInitiative, 'id' | 'name' | 'outcome' | 'window'>,
  input: {
    plans: readonly Pick<GroupPlan, 'plan' | 'name' | 'phase'>[]
    entries: ReadonlyMap<string, Omit<PlanRoadmapEntry, 'initiative'>>
    members: ReadonlyMap<string, GroupMember>
  },
): PlanRoadmapInitiative {
  const states = input.plans.map((plan) => ({
    plan,
    state: memberState(plan, { entry: input.entries.get(plan.plan), member: input.members.get(plan.plan) }),
  }))
  const now = groupStateOf(states.map((one) => one.state))
  const { id, name, outcome, window } = initiative
  return {
    id,
    name,
    outcome,
    window,
    now,
    built: states.reduce((sum, one) => sum + one.state.built, 0),
    total: states.reduce((sum, one) => sum + one.state.total, 0),
    over: states.filter((one) => one.state.state === 'over').length,
    overAt: now.state === 'over' ? now.since : null,
    card:
      now.state === 'over'
        ? groupCardOf(
            input.plans.map((plan) => ({ plan: plan.plan, name: plan.name, card: input.members.get(plan.plan)?.card })),
          )
        : null,
    plans: states.map(({ plan, state }) => ({ ...plan, state: state.state, built: state.built, total: state.total })),
  }
}
