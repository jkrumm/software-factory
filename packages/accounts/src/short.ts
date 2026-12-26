// The order for short weeks as it stands on this machine (packages/accounts/docs/accounts.md §The order for short weeks):
// the setting (override file over the registry over the default) and what the pool's forecast says now. The gate itself
// is `shortHold` in policy.ts; this file is where the two facts it reads come from.
import { type Factors, shippedFactors } from './factors.ts'
import { type SampleLine } from './history.ts'
import { readSampleLines } from './history-store.ts'
import { type ModeView } from './modes.ts'
import {
  DEFAULT_SHORT_ORDER,
  type Cache,
  type PoolState,
  type Registry,
  type ShortOrder,
  accountUnits,
  required,
} from './policy.ts'
import { type Pool, POOL_BASIS_DAYS, forecastPool } from './pool.ts'
import { inPool } from './status.ts'
import { loadOrder } from './store.ts'

const DAY_MS = 86_400_000

export const effectiveOrder = (reg: Registry, set: Partial<ShortOrder>): ShortOrder => ({
  on: set.on ?? reg.shortOrder?.on ?? DEFAULT_SHORT_ORDER.on,
  order: set.order ?? reg.shortOrder?.order ?? DEFAULT_SHORT_ORDER.order,
})

export const readOrder = (reg: Registry, path?: string): ShortOrder => effectiveOrder(reg, loadOrder(path))

/** The forecast as the gate reads it. */
export function poolState(pool: Pool): PoolState {
  const resets = pool.each.flatMap((a) => (a.reset === null ? [] : [Date.parse(a.reset)]))
  return {
    usedPercent: Math.round((1 - pool.left_now / pool.units) * 100),
    runsOut: pool.runs_out.usual === null ? null : Date.parse(pool.runs_out.usual),
    nextReset: resets.length ? Math.min(...resets) : null,
  }
}

/** The pool's state from this machine's sample log; null when there is no forecast (under seven days of samples). */
export function readPoolState(i: {
  reg: Registry
  cache: Cache
  views: Record<string, ModeView>
  nowMs: number
  history?: string
  lines?: readonly SampleLine[]
  factors?: Factors
}): PoolState | null {
  const accounts = Object.entries(i.reg.accounts)
    .filter(([id]) => inPool(i.reg, i.cache, i.views, id))
    .map(([id, a]) => {
      const x = required(i.cache.samples, id)
      return { id, units: accountUnits(a).weekly, w: x.w, wReset: x.w_reset }
    })
  const lines = i.lines ?? readSampleLines(i.history, { sinceMs: i.nowMs - (POOL_BASIS_DAYS + 2) * DAY_MS })
  const r = forecastPool({ nowMs: i.nowMs, accounts, lines, factors: i.factors ?? shippedFactors() })
  return r.pool && poolState(r.pool)
}
