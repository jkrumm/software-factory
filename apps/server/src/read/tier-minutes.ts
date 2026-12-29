import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { type Fact, factsOf } from './kpis-seats.ts'
import { percentile, windowOf } from './stats.ts'

/** The window the working minutes of a seat tier are read over. */
const WEIGHT_DAYS = 7
/** How long its facts are kept: a median over seven days moves by nothing a reader sees in that time. */
const FACTS_KEPT_MS = 10 * 60_000

/** By database handle, so two servers in one process do not share. A run still going is shared too. */
const keptFacts = new WeakMap<SQL, { at: number; facts: Promise<readonly Fact[]> }>()

/** The facts of the window, read anew once `now` is more than `FACTS_KEPT_MS` from the kept read's, either way. */
function weightFacts(sql: SQL, now: Date): Promise<readonly Fact[]> {
  const kept = keptFacts.get(sql)
  if (kept && Math.abs(now.getTime() - kept.at) <= FACTS_KEPT_MS) return kept.facts
  const read = { at: now.getTime(), facts: factsOf(sql, windowOf(now, WEIGHT_DAYS), now) }
  keptFacts.set(sql, read)
  // a failed run is not kept; its callers get the error from the promise they hold
  read.facts.catch(() => {
    if (keptFacts.get(sql) === read) keptFacts.delete(sql)
  })
  return read.facts
}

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
  return weightsOf(await weightFacts(sql, now), leadTier)
}

const RepoRow = z.object({ id: z.string(), repo: z.string() })

/** The same medians over one project's Issues; a project with none in the window takes all projects'. */
export async function readProjectTierMinutes(
  sql: SQL,
  now: Date,
  leadTier: string | null,
  projects: readonly { name: string; repo: string }[],
): Promise<(project: string, tier: string | null) => number | null> {
  const facts = await weightFacts(sql, now)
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

/** Each median is worked out once: a graph asks once a node, and each asking would sort the whole window again. */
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
  const tiers = new Map<string, number | null>()
  const ofTier = (tier: string): number | null => {
    if (!tiers.has(tier)) tiers.set(tier, median(facts.filter((fact) => fact.tier === tier)))
    return tiers.get(tier) ?? null
  }
  return (tier) => {
    const asked = tier ?? leadTier
    return (asked === null ? lead : ofTier(asked)) ?? overall
  }
}
