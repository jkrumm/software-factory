import type { SQL } from 'bun'
import * as z from 'zod'
import type { KpiPart } from '@software-factory/contract'
import { boundedRead } from './bounded.ts'
import { costOfIssueAttempts, type Fact, factsOf, seatGroups } from './kpis-seats.ts'
import { MIN_SAMPLES, percentile } from './stats.ts'
import { ciRunsByRepo, closedIssuesByRepo } from './ci-scorecard.ts'
import { reportCauseOnce } from './report-cause.ts'
import { USAGE_TIMEOUT_MS } from './usage.ts'

interface Window {
  from: Date
  to: Date
}

/** The outcomes that count as a cycle: an Issue that shipped. A dropped or cancelled one is counted apart, never timed. */
export const SHIPPED_OUTCOMES = ['done', 'healed'] as const

/** The tier the owner calls strong: the one the move-up row and the strong seats run on. */
const STRONG_TIER = 'opus'

/** The read of the CI ledger the throughput read owns; one bounded transaction, as the throughput read takes it. */
const CI_TIMEOUT_MS = 10_000

const part = (key: string, label: string, value: number, unit: KpiPart['unit']): KpiPart => ({
  key,
  label,
  value,
  unit,
})

const Oldest = z.object({
  id: z.string(),
  state: z.string(),
  wait_reason: z.string().nullable(),
  ms: z.coerce.number(),
})

/** The open Issue filed longest ago, with the word that says why it is still open: its wait reason, else its state. */
async function oldestOpen(sql: SQL, now: Date): Promise<KpiPart[]> {
  const rows: unknown[] = await sql`
    SELECT i.id, i.state, i.wait_reason, extract(epoch FROM (${now}::timestamptz - f.at)) * 1000 AS ms
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    WHERE i.state <> 'closed'
    ORDER BY f.at, i.id LIMIT 1`
  const [raw] = rows
  if (raw === undefined) return []
  const oldest = Oldest.parse(raw)
  const word = oldest.wait_reason === null ? oldest.state : `${oldest.state}: ${oldest.wait_reason}`
  return [part('oldest_open', `Oldest open Issue: ${oldest.id} (${word})`, oldest.ms, 'ms')]
}

/** Issues closed dropped or cancelled in the window: the ones no cycle figure times. */
async function closedNotShipped(sql: SQL, w: Window): Promise<KpiPart[]> {
  const [row] = await sql`
    SELECT count(*) AS n FROM (
      SELECT DISTINCT ON (issue_id) outcome FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'closed' AND at >= ${w.from} AND at < ${w.to}
      ORDER BY issue_id, version) c
    WHERE c.outcome IN ('dropped', 'cancelled')`
  return [
    part(
      'closed_dropped_cancelled',
      'Closed dropped or cancelled, not timed here',
      z.coerce.number().parse(row?.n),
      'count',
    ),
  ]
}

const IdRow = z.object({ id: z.string() })

/** The Issues of these that closed done or healed in the window. */
async function shippedAmong(sql: SQL, w: Window, issues: readonly string[]): Promise<Set<string>> {
  if (issues.length === 0) return new Set()
  const rows: unknown[] = await sql`
    SELECT DISTINCT e.issue_id AS id FROM factory.issue_events e
    WHERE e.issue_id = ANY(${sql.array([...issues], 'TEXT')}) AND e.result = 'applied' AND e.to_state = 'closed'
      AND e.outcome IN ${sql([...SHIPPED_OUTCOMES])} AND e.at >= ${w.from} AND e.at < ${w.to}`
  return new Set(rows.map((raw) => IdRow.parse(raw).id))
}

/**
 * List dollars per done Issue by the seat of its first lead, and the share of their lead dollars that went to Issues whose
 * first lead ran on the strong tier: an Issue is charged whole to its first lead's tier, a move-up included.
 * Pure over the facts and the dollars of each Issue (`costOfIssueAttempts`): a seat with no Issue has no part.
 */
export function dollarsBySeat(facts: readonly Fact[], dollars: ReadonlyMap<string, number>): KpiPart[] {
  const costOf = (list: readonly Fact[]): number =>
    list.reduce((sum, fact) => sum + (dollars.get(fact.issue_id) ?? 0), 0)
  const bySeat = seatGroups(facts)
    .filter((group) => group.facts.length > 0)
    .map((group): KpiPart => {
      const name = group.seat === 'filed' ? `${group.tier ?? '?'} ${group.effort ?? '?'}` : group.seat
      const key = group.seat === 'filed' ? `filed:${group.tier ?? ''}:${group.effort ?? ''}` : group.seat
      return {
        key: `done_cost:${key}`,
        label: `Dollars per done Issue, ${name} seat (list prices)`,
        value: costOf(group.facts) / group.facts.length,
        unit: 'usd',
        count: group.facts.length,
        n: facts.length,
      }
    })
  const total = costOf(facts)
  const share = total > 0 ? costOf(facts.filter((fact) => fact.tier === STRONG_TIER)) / total : null
  return [
    ...bySeat,
    ...(share === null || facts.length < MIN_SAMPLES
      ? []
      : [
          part(
            'strong_dollar_share',
            'Share of the lead dollars of done Issues whose first lead ran on the strong tier (list prices)',
            share,
            'share',
          ),
        ]),
  ]
}

/** The dollars part: the done Issues whose first lead started in the window, by seat; nothing while the usage schema cannot be read. */
async function costParts(sql: SQL, w: Window, input: { now: Date; usageTimeoutMs: number }): Promise<KpiPart[]> {
  const facts = await factsOf(sql, w, input.now)
  const done = await shippedAmong(
    sql,
    w,
    facts.map((fact) => fact.issue_id),
  )
  const shipped = facts.filter((fact) => done.has(fact.issue_id))
  const dollars = await costOfIssueAttempts(
    sql,
    shipped.map((fact) => fact.issue_id),
    input.usageTimeoutMs,
  )
  return dollars === null ? [] : dollarsBySeat(shipped, dollars)
}

/**
 * CI runs and failed runs per closed Issue, per repo, by the reads the project scorecards of the throughput account take
 * theirs from. Nothing when the CI ledger cannot be read.
 */
async function ciParts(sql: SQL, w: Window): Promise<KpiPart[]> {
  try {
    const rows = await boundedRead(sql, CI_TIMEOUT_MS, async (tx) => {
      const closed = await closedIssuesByRepo(tx, w)
      return [...(await ciRunsByRepo(tx, w)).values()].flatMap((ci) => {
        const issues = closed.get(ci.repo) ?? 0
        return issues > 0 && ci.runs > 0 ? [{ ...ci, issues }] : []
      })
    })
    return rows
      .toSorted((a, b) => b.runs / b.issues - a.runs / a.issues || a.repo.localeCompare(b.repo))
      .flatMap((row): KpiPart[] => [
        {
          key: `ci_runs:${row.repo}`,
          label: `CI runs per closed Issue: ${row.repo}`,
          value: row.runs / row.issues,
          unit: 'per_issue',
          count: row.runs,
          n: row.issues,
        },
        {
          key: `ci_failed:${row.repo}`,
          label: `Failed CI runs per closed Issue: ${row.repo}`,
          value: row.failed_runs / row.issues,
          unit: 'per_issue',
          count: row.failed_runs,
          n: row.issues,
        },
      ])
  } catch (error) {
    reportCauseOnce('kpis.ci_parts', error, { 'limit.ms': CI_TIMEOUT_MS })
    return []
  }
}

/**
 * The figures beside `cycle_p50` that the median hides: the p90 of the same set, the oldest open Issue, the Issues closed
 * dropped or cancelled, and (the current window only, `usage`) what a done Issue cost by seat and what CI ran per closed Issue.
 */
export async function cycleBesideFigures(
  sql: SQL,
  w: Window,
  input: { now: Date; cycles: readonly number[]; usage: boolean; usageTimeoutMs?: number },
): Promise<KpiPart[]> {
  const p90 = percentile(input.cycles, 0.9)
  return [
    ...(p90 === null || input.cycles.length < MIN_SAMPLES
      ? []
      : [part('cycle_p90', 'Cycle, 90th percentile', p90, 'ms')]),
    ...(await oldestOpen(sql, input.now)),
    ...(await closedNotShipped(sql, w)),
    ...(input.usage
      ? [
          ...(await costParts(sql, w, { now: input.now, usageTimeoutMs: input.usageTimeoutMs ?? USAGE_TIMEOUT_MS })),
          ...(await ciParts(sql, w)),
        ]
      : []),
  ]
}
