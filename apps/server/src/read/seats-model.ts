import type { SQL } from 'bun'
import type { Effort, SeatsModel, Tier } from '@software-factory/contract'
import { costOfIssues, kpiWindows, reviewerCostOfIssues } from './kpis.ts'
import { readReviewerKpis } from './kpis-reviewers.ts'
import { readSeatKpis } from './kpis-seats.ts'
import { readSeatMix } from './seat-mix.ts'
import { windowOf } from './stats.ts'

/**
 * The light-seat and cheap-reviewer gates' figures over the last `days` days: the seat table, the reviewer table, the two
 * tripwires that decide on them, and the seat mix over time. A read of its own: the gates are a decision lane, not KPIs.
 */
export async function readSeats(
  sql: SQL,
  options: {
    now: Date
    days: number
    /** the counting epoch: neither the window nor any of `history` reaches back before it (the tripwires keep their own) */
    epoch?: Date | null
    usageTimeoutMs?: number
    /** the role table's reviewer rows, for the words beside the reviewer numbers; absent: the numbers stand alone */
    reviewerRows?: { cheap: { tier: Tier; effort: Effort }; reviewer: { tier: Tier; effort: Effort } } | null
    /** when the open seat takes work and whether the Claude accounts are short now; absent: `always`, unread */
    open?: SeatsModel['open']
  },
): Promise<SeatsModel> {
  const windows = kpiWindows(options.now, options.days, options.epoch ?? null)
  const w = windows.at(-1) ?? windowOf(options.now, options.days)
  return {
    at: options.now.toISOString(),
    days: options.days,
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    open: options.open ?? { when: 'always', claudeShort: null },
    seats: await readSeatKpis(sql, w, {
      now: options.now,
      cost: (issues) => costOfIssues(sql, issues, options.usageTimeoutMs),
      ...(options.usageTimeoutMs === undefined ? {} : { usageTimeoutMs: options.usageTimeoutMs }),
    }),
    ...(await readSeatMix(sql, { now: options.now, current: w, before: windows.slice(0, -1) })),
    reviewers: await readReviewerKpis(sql, w, {
      now: options.now,
      table: { cheap: options.reviewerRows?.cheap ?? null, reviewer: options.reviewerRows?.reviewer ?? null },
      cost: (issues) => reviewerCostOfIssues(sql, issues, options.usageTimeoutMs),
    }),
  }
}
