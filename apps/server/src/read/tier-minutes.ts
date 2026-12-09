import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { type Fact, factsOf } from './kpis-seats.ts'
import { percentile, windowOf } from './stats.ts'

/** The window the working minutes of a seat tier are read over. */
const WEIGHT_DAYS = 7

/**
 * The median working minutes of an Issue by the tier of its first lead: what a node of a critical path weighs, for
 * `plan graph` and the horizon alike. A tier unknown is the lead row's (`leadTier`, else what the lead row's Issues took);
 * a tier with no Issue is all of them. Null: no Issue ran in the window.
 */
export async function readTierMinutes(
  sql: SQL,
  now: Date,
  leadTier: string | null = null,
): Promise<(tier: string | null) => number | null> {
  return weightsOf(await factsOf(sql, windowOf(now, WEIGHT_DAYS), now), leadTier)
}

const RepoRow = z.object({ id: z.string(), repo: z.string() })

/** The same medians over one project's Issues; a project with none in the window takes all projects'. */
export async function readProjectTierMinutes(
  sql: SQL,
  now: Date,
  leadTier: string | null,
  projects: readonly { name: string; repo: string }[],
): Promise<(project: string, tier: string | null) => number | null> {
  const facts = await factsOf(sql, windowOf(now, WEIGHT_DAYS), now)
  const rows: unknown[] =
    facts.length === 0
      ? []
      : await sql`SELECT id, repo FROM factory.issues WHERE id IN ${sql(facts.map((fact) => fact.issue_id))}`
  const repos = new Map(rows.map((raw) => RepoRow.parse(raw)).map((row) => [row.id, row.repo]))
  const own = new Map<string, Fact[]>()
  for (const fact of facts) {
    const project = projectOf(projects, repos.get(fact.issue_id) ?? '')?.name
    if (project !== undefined) own.set(project, [...(own.get(project) ?? []), fact])
  }
  const all = weightsOf(facts, leadTier)
  const weights = new Map([...own].map(([project, list]) => [project, weightsOf(list, leadTier)]))
  return (project, tier) => (weights.get(project) ?? all)(tier)
}

function weightsOf(facts: readonly Fact[], leadTier: string | null): (tier: string | null) => number | null {
  const median = (list: readonly Fact[]): number | null => {
    const ms = percentile(
      list.map((fact) => fact.working_ms),
      0.5,
    )
    return ms === null ? null : Math.round(ms / 60_000)
  }
  const overall = median(facts)
  const lead = median(facts.filter((fact) => fact.seat === 'lead'))
  return (tier) => {
    const asked = tier ?? leadTier
    return (asked === null ? lead : median(facts.filter((fact) => fact.tier === asked))) ?? overall
  }
}
