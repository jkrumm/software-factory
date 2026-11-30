// The seat mix over time: which tier the Issues started on, where the light row moved up, and the windows before, rebuilt
// from the events like the KPIs' history (nothing is stored).

import type { SQL } from 'bun'
import { MIX_SIZES, type SeatHistoryWindow, type SeatMix, type SeatTierShare } from '@software-factory/contract'
import { kpiWindows } from './kpis.ts'
import { type Fact, factsOf, seatGroups } from './kpis-seats.ts'
import { per, windowOf } from './stats.ts'

/** One entry per tier the first leads ran on, most Issues first. */
function tierShares(facts: readonly Fact[]): SeatTierShare[] {
  const counts = new Map<string, number>()
  for (const fact of facts) {
    const tier = fact.tier ?? 'unknown'
    counts.set(tier, (counts.get(tier) ?? 0) + 1)
  }
  return [...counts]
    .map(([tier, issues]) => ({ tier, issues, share: issues / facts.length }))
    .toSorted((a, b) => b.issues - a.issues || a.tier.localeCompare(b.tier))
}

/** The light row's Issues among the facts, the ones moved up and their share. */
function lightMoves(facts: readonly Fact[]) {
  const light = facts.filter((fact) => fact.seat === 'light')
  const movedUp = light.filter((fact) => fact.moved_up).length
  return { issues: light.length, movedUp, movedUpShare: per(movedUp, light.length) }
}

const sizeOf = (fact: Fact) => MIX_SIZES.find((size) => size === fact.size) ?? 'none'

function mixOf(facts: readonly Fact[]): SeatMix {
  return {
    tiers: tierShares(facts),
    lightBySize: MIX_SIZES.map((size) => ({ size, ...lightMoves(facts.filter((fact) => sizeOf(fact) === size)) })),
  }
}

function historyWindow(w: { from: Date; to: Date }, facts: readonly Fact[]): SeatHistoryWindow {
  return {
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    tiers: tierShares(facts),
    light: lightMoves(facts),
    seats: seatGroups(facts).map((group) => {
      const regressions = group.facts.reduce((sum, fact) => sum + fact.regressions, 0)
      return {
        seat: group.seat,
        tier: group.tier,
        effort: group.effort,
        issues: group.facts.length,
        regressions,
        regressionsPerIssue: per(regressions, group.facts.length),
      }
    }),
  }
}

/** The mix of the window of `days` days that ends now, and of each window before it back to the counting epoch. */
export async function readSeatMix(
  sql: SQL,
  options: { now: Date; days: number; epoch: Date | null },
): Promise<{ mix: SeatMix; history: SeatHistoryWindow[] }> {
  const current = windowOf(options.now, options.days)
  const before = kpiWindows(options.now, options.days, options.epoch).slice(0, -1)
  // one read over the whole span: an Issue's first lead start puts it in exactly one window
  const facts = await factsOf(sql, { from: before[0]?.from ?? current.from, to: current.to }, options.now)
  const within = (w: { from: Date; to: Date }) =>
    facts.filter((fact) => fact.started_at >= w.from && fact.started_at < w.to)
  return { mix: mixOf(within(current)), history: before.map((w) => historyWindow(w, within(w))) }
}
