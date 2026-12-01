import type { CapacityLoopModel, RetroCapacityFigure, RetroCapacityTune } from '@software-factory/contract'

/** Half of this many minutes a day over the load ceiling or more is no low load. */
export const OVER_HIGH_PER_DAY = 60
/** A test-slot wait (p90) from which the base of the slots is too small. */
export const WAIT_HIGH_MS = 10 * 60_000

type Totals = Pick<CapacityLoopModel, 'days' | 'throughput' | 'minutesOverCeiling' | 'slotWait'>

/**
 * The capacity figures a retro signal can be filed against (`kpi=<key>` in its marker): per day, so a window of any length
 * compares with another. A figure with nothing behind it is null, never 0.
 */
export function capacityFigures(model: Totals): RetroCapacityFigure[] {
  const days = Math.max(1, model.days)
  return [
    {
      key: 'closed_per_day',
      label: 'Issues closed per day',
      value: model.throughput.total / days,
      unit: 'count',
    },
    {
      key: 'minutes_over_ceiling_per_day',
      label: 'Minutes a day over the load ceiling',
      value: model.minutesOverCeiling.total / days,
      unit: 'minutes',
    },
    {
      key: 'slot_wait_p90_ms',
      label: 'Test-slot wait, p90',
      value: model.slotWait.n === 0 ? null : model.slotWait.p90Ms,
      unit: 'ms',
    },
  ]
}

const figure = (figures: readonly RetroCapacityFigure[], key: string): number | null =>
  figures.find((f) => f.key === key)?.value ?? null

/**
 * The one setting to change first, by fixed rules (no model): a long slot wait with the load low raises the base of the
 * slots. Too long over the ceiling names none: no setting takes less on, the load tripwire holds the leads and the extra
 * test slots. Null when nothing is out of range. The reason says what the rule saw; which gate held the queue is in the
 * hours per reason of `factory read throughput` and the parts of `queue_wait_p90`.
 */
export function tuneConstant(figures: readonly RetroCapacityFigure[]): RetroCapacityTune | null {
  const over = figure(figures, 'minutes_over_ceiling_per_day') ?? 0
  const wait = figure(figures, 'slot_wait_p90_ms')
  const lowLoad = over < OVER_HIGH_PER_DAY / 2
  if (lowLoad && wait !== null && wait >= WAIT_HIGH_MS)
    return {
      constant: 'slots',
      direction: 'up',
      reason: `the test-slot wait p90 was ${Math.round(wait / 60_000)} minutes while the load stayed low`,
    }
  return null
}
