// What came of the decisions: per plan, the owner's words and the figures of its measurement rows. Plan files and events
// hold all of it; no verdict is guessed from prose. A work repo is left out.

import {
  DECISION_OVERDUE_DAYS,
  DecisionResultsModel,
  Measured,
  notBeforeMs,
  PLAN_SHIPPED_OUTCOMES,
  type DecisionMeasure,
} from '@software-factory/contract'
import { isReadRow, listed, servedFolderRows, type FolderRow } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { changeTitle } from './plain.ts'
import { shortOf } from './short-name.ts'
import { plain } from './words.ts'
import { productOfStored, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { reusedRows } from './chain.ts'
import { readFolderRows } from './plan-rows.ts'

const DAY_MS = 86_400_000
/** what releases a `needs` wait, as the planner has it */
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

const Plan = z.object({
  id: z.string(),
  project: z.string(),
  plan: z.string(),
  title: z.string().nullable(),
  decided: z.unknown(),
  about: z.unknown(),
})
const Decided = z.array(z.object({ date: z.string(), words: z.string() })).catch([])
const Need = z.union([
  z.string(),
  z.object({ row: z.string(), days: z.number().optional(), closed: z.boolean().optional() }),
])
const Head = z.object({
  title: z.string().optional(),
  name: z.string().optional(),
  repo: z.string().optional(),
  issue: z.number().int().optional(),
  needs: z.array(Need).optional(),
  gates: z.array(z.unknown()).optional(),
})
const DateGate = z.object({ date: z.string() })
const Filed = z.object({ project: z.string(), row_key: z.string(), issue_id: z.string() })
const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  name: z.string().nullable(),
  closed_at: z.date().nullable(),
  outcome: z.string().nullable(),
  measured: z.unknown(),
})

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

interface Row {
  project: string
  key: string
  plan: string
  head: z.infer<typeof Head>
  issue: string | null
}

/** When the row's figure is due: the close of what it needs plus its days, or its date gate, whichever is later. */
function dueOf(
  row: Row,
  issueOf: (ref: string, project: string) => z.infer<typeof IssueRow> | undefined,
): number | null {
  const times: number[] = []
  for (const need of row.head.needs ?? []) {
    const { row: ref, days, closed } = typeof need === 'string' ? { row: need, days: 0, closed: false } : need
    const target = issueOf(ref, row.project)
    if (!target?.closed_at) return null
    if (!closed && !SHIPPED.has(target.outcome ?? '')) return null
    times.push(target.closed_at.getTime() + (days ?? 0) * DAY_MS)
  }
  for (const gate of row.head.gates ?? []) {
    const dated = DateGate.safeParse(gate)
    if (dated.success) times.push(notBeforeMs(dated.data.date))
  }
  return times.length === 0 ? null : Math.max(...times)
}

/**
 * The plans with a decision in the window (the plan's newest dated words, or a figure due or read in it), each with its
 * measurement rows. A plan with words and no measurement row is only counted.
 */
export async function readDecisionResults(
  sql: SQL,
  input: { now: Date; days: number; productsFile: unknown },
): Promise<DecisionResultsModel> {
  const now = input.now.getTime()
  const from = now - input.days * DAY_MS
  const projects = await loadProjects(sql)
  const products = productsOf(input.productsFile, { order: [], of: () => 'Other' }, projects)
  const open = new Set(projects.filter((p) => !products.isWork(p.name)).map((p) => p.name))
  const plans = (
    (await sql`SELECT id, project, plan, title, decided, about FROM factory.plans ORDER BY id`) as unknown[]
  )
    .map((raw) => Plan.parse(raw))
    .filter((plan) => open.has(plan.project))
  const folder = await readFolderRows(sql)
  const filed = new Map(
    ((await sql`SELECT project, row_key, issue_id FROM factory.planning_filed_rows`) as unknown[]).map((raw) => {
      const row = Filed.parse(raw)
      return [`${row.project}:${row.row_key}`, row.issue_id] as const
    }),
  )
  // a key filed for another row that has closed is no Issue of this one (the chain's rule)
  const served = [...folder].flatMap(([project, stored]) =>
    servedFolderRows(stored, new Set()).map(({ row }) => ({ project, row })),
  )
  for (const ref of await reusedRows(sql, served, filed)) filed.delete(ref as `${string}:${string}`)
  const rows: Row[] = [...folder].flatMap(([project, stored]) =>
    stored.filter(listed).flatMap((one) => {
      const head = Head.safeParse(one.head)
      if (!head.success) return []
      const issue = head.data.issue === undefined ? filed.get(`${project}:${one.key}`) : `issue_${head.data.issue}`
      return [{ project, key: one.key, plan: one.plan, head: head.data, issue: issue ?? null, raw: one.head }]
    }),
  )
  const measuring = rows.filter((row) =>
    isReadRow(
      (folder.get(row.project)?.find((one) => one.key === row.key)?.head ?? undefined) as FolderRow['row'] | undefined,
    ),
  )
  const issueByRow = new Map(
    rows.flatMap((row) => (row.issue ? [[`${row.project}:${row.key}`, row.issue] as const] : [])),
  )
  const refId = (ref: string, project: string): string | undefined => {
    if (ref.startsWith('#')) return `issue_${ref.slice(1)}`
    const key = (ref.includes(':') ? ref : `${project}:${ref}`) as `${string}:${string}`
    return issueByRow.get(key) ?? filed.get(key)
  }
  const wanted = new Set(
    measuring.flatMap((row) => [
      ...(row.issue ? [row.issue] : []),
      ...(row.head.needs ?? []).flatMap((need) => refId(typeof need === 'string' ? need : need.row, row.project) ?? []),
    ]),
  )
  const issueRows: unknown[] =
    wanted.size === 0
      ? []
      : await sql`
          SELECT i.id, i.repo, i.name, i.closed_at, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome,
            (SELECT e.payload->'measured' FROM factory.issue_events e
              WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind IN ('shipped', 'closed')
                AND e.payload->'measured' IS NOT NULL
              ORDER BY e.version DESC LIMIT 1) AS measured
          FROM factory.issues i WHERE i.id IN ${sql([...wanted])}`
  const issues = new Map(issueRows.map((raw) => IssueRow.parse(raw)).map((row) => [row.id, row]))
  const issueOf = (ref: string, project: string) => issues.get(refId(ref, project) ?? '')

  const measureOf = (row: Row): DecisionMeasure & { at: number | null } => {
    const own = row.issue === null ? undefined : issues.get(row.issue)
    const figures = Measured.safeParse(json(own?.measured))
    const read = figures.success ? figures.data : []
    const closed = own?.closed_at?.getTime() ?? null
    const due = dueOf(row, issueOf) ?? closed
    const state =
      read.length > 0
        ? 'read'
        : closed !== null || (due !== null && now > due + DECISION_OVERDUE_DAYS * DAY_MS)
          ? 'never_read'
          : due === null
            ? 'waiting'
            : 'due'
    return {
      row: row.key,
      title: changeTitle(row.head.title ?? row.key),
      short: shortOf(own?.name ?? row.head.name, row.head.title ?? row.key),
      issue: row.issue,
      state,
      due: due === null ? null : day(due),
      figures: read,
      at: due,
    }
  }

  const out: DecisionResultsModel['plans'] = []
  const unnamed: string[] = []
  for (const plan of plans) {
    const decided = Decided.parse(json(plan.decided) ?? [])
    const date =
      decided
        .map((one) => one.date)
        .toSorted()
        .at(-1) ?? null
    // a row built in a work repo goes with it
    const own = measuring.filter((row) => {
      const issue = row.issue === null ? undefined : issues.get(row.issue)
      const repo = issue?.repo ?? row.head.repo
      return row.project === plan.project && row.plan === plan.plan && (!repo || !products.isWork(repo))
    })
    const measures = own.map(measureOf)
    const recent = date !== null && Date.parse(date) >= from
    if (own.length === 0) {
      // a plan whose measurements all sit in a work repo did name a figure: it is left out, not counted
      if (recent && !measuring.some((row) => row.project === plan.project && row.plan === plan.plan))
        unnamed.push(plan.id)
      continue
    }
    if (!recent && !measures.some((one) => one.at !== null && one.at >= from)) continue
    out.push({
      plan: plan.id,
      title: plain(plan.title ?? plan.plan, 120),
      product: productOfStored(products, { about: json(plan.about), project: plan.project, open }),
      date,
      decided,
      measures: measures.map(({ at: _at, ...one }) => one),
    })
  }
  return DecisionResultsModel.parse({
    at: input.now.toISOString(),
    days: input.days,
    plans: out.toSorted((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.plan.localeCompare(b.plan)),
    noFigureNamed: { count: unnamed.length, plans: unnamed },
  })
}
