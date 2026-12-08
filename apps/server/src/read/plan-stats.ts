import { PLAN_SHIPPED_OUTCOMES, type PlanStatsModel, type PlanStatsRows } from '@software-factory/contract'
import { servedFolderRows } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import { issueId } from '../kernel/ids.ts'
import { followFigures, readFollowShips } from './fix-follow.ts'
import { appetitesOf, figureOf, type HorizonOptions, longest, productOfPlan, readPlans, round } from './horizon.ts'
import { firstWatches, passedWithCiRead } from './kpis-flow.ts'
import { costOfIssueAttempts } from './kpis-seats.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { readFolderRows } from './plan-rows.ts'
import { readStoredPlanFiles } from './stored-plan-files.ts'

/**
 * The figures of one plan or product (`plan stats`). A row is a row of the stored plans or one the factory ever filed
 * (`planning_filed_rows`), so a row pruned from its file still counts; each is in exactly one class. Tables only, no file.
 * A work repo is in none of it.
 */

const USAGE_TIMEOUT_MS = 3_000
const HOUR_MS = 3_600_000
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

const FiledRow = z.object({ project: z.string(), row_key: z.string(), issue_id: z.string(), plan: z.string() })
const IssueRow = z.object({
  id: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
  filed_at: z.date().nullable(),
  closed_at: z.date().nullable(),
})
type IssueFact = z.infer<typeof IssueRow>

interface Row {
  plan: string
  issue: string | null
}

/** Every row by `project:key`; the filed record wins, as it outlives the file. */
async function rowsRead(sql: SQL): Promise<Row[]> {
  const [stored, folderRows, filed] = await Promise.all([
    readStoredPlanFiles(sql),
    readFolderRows(sql),
    sql`
      SELECT f.project, f.row_key, f.issue_id,
        coalesce(i.plan, f.plan, r.project || '/' || r.plan, f.project || '/plan.yaml') AS plan
      FROM factory.planning_filed_rows f
      JOIN factory.issues i ON i.id = f.issue_id
      LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''` as Promise<
      unknown[]
    >,
  ])
  const rows = new Map<string, Row>()
  const issueOf = (issue: number | undefined): string | null => (issue === undefined ? null : issueId(issue))
  for (const { project, rows: legacy } of stored) {
    const keys = new Set(legacy.flatMap((row) => row.key ?? []))
    for (const { row, plan } of servedFolderRows(folderRows.get(project) ?? [], keys))
      rows.set(`${project}:${row.key}`, { plan: `${project}/${plan}`, issue: issueOf(row.issue) })
    for (const [at, row] of legacy.entries())
      rows.set(`${project}:${row.key ?? `#${at}`}`, { plan: `${project}/plan.yaml`, issue: issueOf(row.issue) })
  }
  for (const raw of filed) {
    const row = FiledRow.parse(raw)
    rows.set(`${row.project}:${row.row_key}`, { plan: row.plan, issue: row.issue_id })
  }
  return [...rows.values()]
}

async function issuesRead(sql: SQL, ids: readonly string[]): Promise<Map<string, IssueFact>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT i.id, i.state, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome,
      (SELECT min(e.at) FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.kind = 'filed' AND e.result = 'applied') AS filed_at,
      (SELECT max(e.at) FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'closed') AS closed_at
    FROM factory.issues i WHERE i.id IN ${sql([...ids])}`
  return new Map(rows.map((raw) => IssueRow.parse(raw)).map((row) => [row.id, row]))
}

async function followsOf(sql: SQL, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0
  const [row] = await sql`
    SELECT count(*)::int AS n FROM factory.planning_edges WHERE kind = 'follows' AND after_issue IN ${sql([...ids])}`
  return z.object({ n: z.number() }).parse(row).n
}

const medianOf = (values: readonly number[]): number | null => {
  const sorted = values.toSorted((a, b) => a - b)
  const low = sorted[Math.floor((sorted.length - 1) / 2)]
  const high = sorted[Math.ceil((sorted.length - 1) / 2)]
  return low === undefined || high === undefined ? null : round((low + high) / 2)
}

const shareOf = (part: number, whole: number): number | null => (whole === 0 ? null : round(part / whole))

/** The stats of one plan (`<project>/<plan>`) or of a product's plans together; null when the name is neither. */
export async function readPlanStats(
  sql: SQL,
  options: HorizonOptions & { name: string; days?: number | undefined },
): Promise<PlanStatsModel | null> {
  const { name, now } = options
  const [found, allRows] = await Promise.all([readPlans(sql, options), rowsRead(sql)])
  const { read, counted, standsOf, paths, shipped } = found
  const open = new Set(read.open.map((p) => p.name))
  const known = new Set(
    [...read.plans.map((p) => p.id), ...allRows.map((r) => r.plan), ...read.issues.map((i) => i.plan)].filter((id) =>
      open.has(id.slice(0, id.indexOf('/'))),
    ),
  )
  const scope = name.includes('/') ? 'plan' : 'product'
  const plans = [...known]
    .filter((id) => (scope === 'plan' ? id === name : productOfPlan(read.products, id) === name))
    .sort()
  const isProduct = read.open.some((p) => read.products.productOf(p.name) === name)
  if (plans.length === 0 && !(scope === 'product' && isProduct)) return null
  const selected = new Set(plans)
  const product = scope === 'product' ? name : productOfPlan(read.products, name)

  const rows = allRows.filter((row) => selected.has(row.plan))
  const rowIssues = [...new Set(rows.flatMap((row) => row.issue ?? []))]
  const facts = await issuesRead(sql, rowIssues)

  const tally: PlanStatsRows = {
    total: rows.length,
    planned: 0,
    filed: 0,
    running: 0,
    blocked: { work: 0, gate: 0, owner: 0, stranded: 0 },
    held: 0,
    shipped: 0,
    dropped: 0,
    cancelled: 0,
  }
  const from = options.days === undefined ? new Date(0) : new Date(now.getTime() - options.days * 24 * HOUR_MS)
  const shippedIssues = new Set<string>()
  let shippedRows = 0
  const spans: number[] = []
  for (const row of rows) {
    const fact = row.issue === null ? undefined : facts.get(row.issue)
    if (!fact) {
      tally.planned++
      continue
    }
    if (fact.state !== 'closed') {
      const stands = standsOf(fact.id)
      if (stands === null) tally.running++
      else if (stands === 'ready') tally.filed++
      else if (stands === 'held') tally.held++
      else tally.blocked[stands]++
      continue
    }
    const how = SHIPPED.has(fact.outcome ?? '') ? 'shipped' : fact.outcome === 'dropped' ? 'dropped' : 'cancelled'
    tally[how]++
    if (!fact.closed_at || fact.closed_at < from) continue
    if (fact.filed_at) spans.push((fact.closed_at.getTime() - fact.filed_at.getTime()) / HOUR_MS)
    if (how === 'shipped') {
      shippedRows++
      shippedIssues.add(fact.id)
    }
  }

  // every Issue of the plans, a follow-up that joined one too: the dollars `plan list` holds against the appetite
  const planIssues = read.issues.filter((issue) => selected.has(issue.plan))
  const costed = [...new Set([...planIssues.map((issue) => issue.id), ...rowIssues])]
  const [followUps, ships, watches, dollars] = await Promise.all([
    followsOf(sql, [...shippedIssues]),
    readFollowShips(sql, { from, to: now, issues: rowIssues }),
    firstWatches(sql, { from, to: now, issues: rowIssues }),
    costed.length === 0 ? new Map<string, number>() : costOfIssueAttempts(sql, costed, USAGE_TIMEOUT_MS),
  ])
  const usdOf = (ids: readonly string[]): number | null =>
    dollars === null ? null : round(ids.reduce((sum, id) => sum + (dollars.get(id) ?? 0), 0))

  const appetites = appetitesOf(read.plans)
  const budgeted = plans.filter((plan) => appetites.has(plan))
  const appetite = (() => {
    if (budgeted.length === 0) return null
    const usd = budgeted.reduce((sum, plan) => sum + (appetites.get(plan) ?? 0), 0)
    const usedUsd = usdOf(planIssues.filter((issue) => appetites.has(issue.plan)).map((issue) => issue.id))
    return { usd, usedUsd, share: usedUsd === null ? null : shareOf(usedUsd, usd) }
  })()

  const figure = figureOf({
    issues: counted.filter((issue) => selected.has(issue.plan)),
    plans: plans.length,
    shipped7d: shipped.get(product) ?? 0,
    criticalPathDays: longest(paths, plans),
  })
  const fixed = followFigures(ships, now)
  const passed = watches.filter(passedWithCiRead).length

  return {
    at: now.toISOString(),
    queueRead: (options.queue ?? null) !== null,
    name,
    scope,
    plans,
    days: options.days ?? null,
    rows: tally,
    followUpsByEdge: { followUps, shippedRows, perShippedRow: shareOf(followUps, shippedRows) },
    fixFollow72h: { due: fixed.due72h, followed: fixed.followed72h, share: fixed.share72h },
    firstVerification: { watched: watches.length, passed, share: shareOf(passed, watches.length) },
    leadUsd: usdOf(costed),
    medianFiledToClosedHours: medianOf(spans),
    criticalPathDays: figure.criticalPathDays,
    horizonDays: figure.days,
    appetite,
  }
}
