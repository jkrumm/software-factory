import type { SQL } from 'bun'
import { factsOf } from './kpis-seats.ts'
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
  const facts = await factsOf(sql, windowOf(now, WEIGHT_DAYS), now)
  const median = (list: typeof facts): number | null => {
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
