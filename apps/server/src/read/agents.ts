import { type AgentRow, type AgentsModel, FINDER_LOOPS, ISSUE_OUTCOMES } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { MEMBER_NAMES } from '../kernel/events.ts'
import { projectOf } from '../kernel/project-of.ts'
import { isNoiseFinding } from '../kernel/workers.ts'
import { filedByOf } from './filing-agent.ts'
import { type IssueCosts, issueCosts } from './issue-costs.ts'
import { ownerDecision, ownerTouch, ownerVerdict, TOUCH_EVENTS } from './kpis.ts'
import { loadProjects } from './project-page.ts'

/**
 * What each loop and team member filed over the last days, and what became of it. An Issue counts by the day it was filed
 * and by `filedByOf`; an Issue of a work repo, or of no project, is left out as `readShipSplit` leaves it. Read-only SQL.
 */

const DAY_MS = 24 * 3_600_000

/** Every agent that has a row, whether it filed or not. */
const AGENTS: readonly string[] = [...FINDER_LOOPS, 'steward', ...MEMBER_NAMES]

const Filed = z.object({
  id: z.string(),
  repo: z.string(),
  outcome: z.enum(ISSUE_OUTCOMES).nullable(),
  filed_by: z.string(),
})
const Verdict = z.object({ issue_id: z.string(), verdict: z.enum(['moved', 'flat', 'worse', 'unmeasured']) })
const Act = z.object({ act: z.string(), issue_id: z.string() })

type Filed = z.infer<typeof Filed>

/** The best of an Issue's findings' verdicts (moved over flat over worse); null when none of them was read. */
async function verdictsOf(sql: SQL, ids: readonly string[]) {
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (issue_id) issue_id, verdict FROM factory.loop_findings
    WHERE issue_id IN ${sql([...ids])} AND verdict IN ('moved', 'flat', 'worse')
    ORDER BY issue_id, CASE verdict WHEN 'moved' THEN 0 WHEN 'flat' THEN 1 ELSE 2 END`
  return new Map(rows.map((raw) => Verdict.parse(raw)).map((row) => [row.issue_id, row.verdict]))
}

/**
 * The owner's acts on these Issues at any time up to `now`, one row per act and Issue: his touches (bursts not collapsed),
 * the Decisions he answered, the Errands he closed (raised by the Issue or joined by it) and his verdicts on its artifacts.
 */
async function ownerActsOn(sql: SQL, ids: readonly string[], now: Date) {
  const ever = { from: new Date(0), to: now }
  const in_ = () => sql([...ids])
  const rows: unknown[] = await sql`
    SELECT 'event:' || id AS act, issue_id FROM factory.issue_events
      WHERE issue_id IN ${in_()} AND ${ownerTouch(sql, TOUCH_EVENTS)}
    UNION ALL
    SELECT 'decision:' || d.id, d.issue_id FROM factory.decisions d
      WHERE d.issue_id IN ${in_()} AND ${ownerDecision(sql, ever)}
    UNION ALL
    SELECT 'errand:' || id, issue_id FROM factory.errands WHERE closed_by = 'owner' AND issue_id IN ${in_()}
    UNION ALL
    SELECT 'errand:' || j.errand_id, j.issue_id FROM factory.errand_joins j
      JOIN factory.errands r ON r.id = j.errand_id
      WHERE r.closed_by = 'owner' AND j.issue_id IN ${in_()}
    UNION ALL
    SELECT 'verdict:' || v.artifact_id || ':' || v.revision, a.issue_id FROM factory.verdicts v
      JOIN factory.artifacts a ON a.id = v.artifact_id
      WHERE a.issue_id IN ${in_()} AND ${ownerVerdict(sql, ever)}`
  return rows.map((raw) => Act.parse(raw))
}

async function rowOf(
  cost: IssueCosts,
  agent: string,
  filed: readonly Filed[],
  facts: { verdicts: ReadonlyMap<string, z.infer<typeof Verdict>['verdict']>; acts: readonly z.infer<typeof Act>[] },
): Promise<AgentRow> {
  const ids = filed.map((issue) => issue.id)
  const own = new Set(ids)
  const shipped = filed.filter((issue) => issue.outcome === 'done' || issue.outcome === 'healed').length
  const dropped = filed.filter((issue) => issue.outcome === 'dropped' || issue.outcome === 'cancelled').length
  const closed = filed.filter((issue) => issue.outcome !== null)
  const noise = closed.filter((issue) =>
    isNoiseFinding({ outcome: issue.outcome, verdict: facts.verdicts.get(issue.id) ?? null }),
  ).length
  return {
    agent,
    kind: (MEMBER_NAMES as readonly string[]).includes(agent) ? 'member' : 'loop',
    filed: filed.length,
    open: filed.length - shipped - dropped,
    shipped,
    dropped,
    noise,
    share: closed.length === 0 ? null : noise / closed.length,
    // an Errand several of its Issues wait on is one act
    ownerActs: new Set(facts.acts.filter((act) => own.has(act.issue_id)).map((act) => act.act)).size,
    dollars: await cost.ofIssues(ids),
  }
}

export async function readAgents(sql: SQL, input: { now: Date; days: number }): Promise<AgentsModel> {
  const { now, days } = input
  const from = new Date(now.getTime() - days * DAY_MS)
  const projects = (await loadProjects(sql)).filter((project) => !project.work)
  const rows: unknown[] = await sql`
    SELECT i.id, i.repo, i.outcome, ${filedByOf(sql)} AS filed_by
    FROM factory.issue_events f JOIN factory.issues i ON i.id = f.issue_id
    WHERE f.kind = 'filed' AND f.result = 'applied' AND f.at >= ${from} AND f.at <= ${now}
      AND ${filedByOf(sql)} IS NOT NULL`
  const issues = rows.map((raw) => Filed.parse(raw)).filter((issue) => projectOf(projects, issue.repo) !== undefined)

  const ids = issues.map((issue) => issue.id)
  const [verdicts, acts] =
    ids.length === 0
      ? [new Map<string, z.infer<typeof Verdict>['verdict']>(), []]
      : await Promise.all([verdictsOf(sql, ids), ownerActsOn(sql, ids, now)])

  const byAgent = new Map<string, Filed[]>(AGENTS.map((agent) => [agent, []]))
  for (const issue of issues) byAgent.set(issue.filed_by, [...(byAgent.get(issue.filed_by) ?? []), issue])

  // all of them at once first: each agent's price is then a sum in memory
  const cost = issueCosts(sql)
  await cost.ofIssues(ids)
  const agents: AgentRow[] = []
  for (const [agent, filed] of byAgent) agents.push(await rowOf(cost, agent, filed, { verdicts, acts }))
  agents.sort((a, b) => b.filed - a.filed || a.agent.localeCompare(b.agent))
  return { from: from.toISOString(), to: now.toISOString(), days, agents }
}
