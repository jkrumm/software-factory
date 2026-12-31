// The forecast of the whole pool (packages/accounts/docs/accounts.md §Pool): what all accounts together have left, day by
// day for 28 days, from what they used per day in the last 14. It judges no account and changes no pick. Pure.
import { type Factor, type Factors, factorAt } from './factors.ts'
import { type SampleLine, replayAccount } from './history.ts'
import { weeklyGains } from './measure.ts'
import { requiredAt } from './policy.ts'

export const POOL_METHOD = 'pool-days-v1'
export const POOL_BASIS_DAYS = 14
export const POOL_MIN_DAYS = 7
export const POOL_AHEAD_DAYS = 28
const HOUR_MS = 3600_000
const DAY_MS = 24 * HOUR_MS
const WEEK_H = 168

export interface PoolAccount {
  id: string
  /** weekly capacity units (accountUnits): an Ultra's week is 2, a Max's 1 */
  units: number
  /** the weekly percent now and its reset (epoch s), as the cached sample has them */
  w: number | null
  wReset: number | null
}

export interface PoolInput {
  nowMs: number
  accounts: readonly PoolAccount[]
  /** the sample lines of these accounts, reaching back past the basis */
  lines: readonly SampleLine[]
  factors: Factors
}

export interface Band {
  /** what is left when the busy pace goes on (the least), at the usual and at the quiet one (the most), in units */
  low: number
  usual: number
  high: number
}

export interface Pool {
  method: string
  /** the weekly capacity of the accounts counted, and how many they are */
  units: number
  accounts: number
  /** whole days of history behind the percentiles */
  basis_days: number
  /** units used per day at factor 1: the 25th, 50th and 75th percentile of the days */
  per_day: { quiet: number; usual: number; busy: number }
  /** the percent of one week's capacity that seven usual days need at factor 1 */
  week_percent: number
  left_now: number
  /** what was left every six hours of the basis, oldest first, the last one now; a time before every account had a sample is left out */
  past: { at: string; left: number }[]
  /** the dates ahead at which the factor changes, with the factor from then on */
  changes: { at: string; factor: number }[]
  /**
   * per account counted, at the usual pace: the percent used now, its next reset (null: no week running), the percent that
   * expires there and, when it is empty before that, the hour it is
   */
  each: { id: string; units: number; used: number; reset: string | null; unused: number; full_at: string | null }[]
  /** per day ahead: its end, the factor over it (hourly mean) and what is left then */
  days: { at: string; factor: number; left: Band }[]
  /** per weekly reset ahead: what expires unused then, at the busy (low), usual and quiet (high) pace */
  expiring: ({ at: string } & Band)[]
  /** when the pool is first empty while work is asked for; null: not in the days ahead */
  runs_out: { usual: string | null; busy: string | null }
  /** why the factors file was not used, null when it was */
  warning: string | null
}

export type PoolResult = { pool: Pool; reason: null } | { pool: null; reason: string }

const round2 = (n: number) => Math.round(n * 100) / 100
const iso = (ms: number) => new Date(ms).toISOString()

/** The p-quantile of sorted values, linear between neighbours. */
const quantile = (sorted: readonly number[], p: number): number => {
  const at = (sorted.length - 1) * p
  const lo = sorted[Math.floor(at)] ?? 0
  const hi = sorted[Math.ceil(at)] ?? lo
  return lo + (hi - lo) * (at - Math.floor(at))
}

/** The factor over [from, to) as the mean of its hours. */
const meanFactor = (list: readonly Factor[], from: number, to: number): number => {
  const hours = Math.max(1, Math.round((to - from) / HOUR_MS))
  let sum = 0
  for (let h = 0; h < hours; h++) sum += factorAt(list, from + ((h + 0.5) * (to - from)) / hours)
  return sum / hours
}

/**
 * The units used in each of the `days` 24-hour blocks ending at `nowMs`, newest first, taken to factor 1. A rise is spread
 * evenly over the time it happened in, and each part is divided by the factor in force then.
 */
export function dailyUse(
  i: Pick<PoolInput, 'nowMs' | 'accounts' | 'lines'> & { factors: readonly Factor[]; days: number },
): number[] {
  const out = Array.from({ length: i.days }, () => 0)
  for (const a of i.accounts) {
    for (const g of weeklyGains(i.lines, a.id)) {
      const n = Math.max(1, Math.round((g.ts - g.from) / (15 * 60_000)))
      for (let k = 0; k < n; k++) {
        const t = g.from + ((k + 0.5) * (g.ts - g.from)) / n
        const d = Math.floor((i.nowMs - t) / DAY_MS)
        if (d >= 0 && d < i.days) out[d] = requiredAt(out, d) + (g.points * a.units) / 100 / n / factorAt(i.factors, t)
      }
    }
  }
  return out
}

interface Held {
  units: number
  left: number
  /** epoch ms of the next weekly reset, null for a window not yet opened: it has no reset to lose work to */
  reset: number | null
}

const heldOf = (a: PoolAccount, nowMs: number): Held => {
  let reset = a.wReset === null ? null : a.wReset * 1000
  const past = reset !== null && reset <= nowMs
  while (reset !== null && reset <= nowMs) reset += WEEK_H * HOUR_MS
  const used = past ? 0 : Math.min(100, Math.max(0, a.w ?? 0))
  return { units: a.units, left: (a.units * (100 - used)) / 100, reset }
}

/**
 * `perDay` units at factor 1 asked of the pool every day, hour by hour: each hour takes from the account whose reset is
 * soonest first; a reset throws away what is left there and fills the account. What no account can give is lost.
 */
export function simulatePool(i: {
  nowMs: number
  accounts: readonly PoolAccount[]
  factors: readonly Factor[]
  perDay: number
  days: number
}): {
  left: number[]
  expired: { at: number; units: number }[]
  runsOut: number | null
  /** per account, in the order given: what expires at its first reset and when it was empty before that */
  first: { unused: number; fullAt: number | null }[]
  /** per account, in the order given: what is left at the end of each hour, and each of its resets with what was left before */
  hourly: { left: number[]; resets: { at: number; left: number }[] }[]
  /** per time of a reset, oldest first: what all accounts had left before and after it */
  refills: { at: number; before: number; after: number }[]
} {
  const held = i.accounts.map((a) => heldOf(a, i.nowMs))
  const first = held.map((a): { unused: number; fullAt: number | null } => ({
    unused: 0,
    fullAt: a.left <= 1e-9 ? i.nowMs : null,
  }))
  const seen = held.map(() => false)
  const hourly = held.map(() => ({ left: [] as number[], resets: [] as { at: number; left: number }[] }))
  const refills: { at: number; before: number; after: number }[] = []
  const all = () => held.reduce((s, a) => s + a.left, 0)
  const left: number[] = []
  const expired: { at: number; units: number }[] = []
  let runsOut: number | null = null
  for (let h = 0; h < i.days * 24; h++) {
    const from = i.nowMs + h * HOUR_MS
    let want = (i.perDay / 24) * factorAt(i.factors, from + HOUR_MS / 2)
    for (const a of [...held].sort((x, y) => (x.reset ?? Infinity) - (y.reset ?? Infinity))) {
      const take = Math.min(a.left, want)
      a.left -= take
      want -= take
    }
    if (want > 1e-9 && runsOut === null) runsOut = from
    // in the order of their times, so what `refills` says the pool had before and after each one follows on
    for (const [k, a] of [...held.entries()].sort(([, x], [, y]) => (x.reset ?? Infinity) - (y.reset ?? Infinity))) {
      const own = requiredAt(first, k)
      if (!seen[k] && a.left <= 1e-9 && own.fullAt === null) own.fullAt = from
      if (a.reset === null || a.reset > from + HOUR_MS) continue
      if (!seen[k]) {
        own.unused = a.left
        seen[k] = true
      }
      expired.push({ at: a.reset, units: a.left })
      requiredAt(hourly, k).resets.push({ at: a.reset, left: a.left })
      const before = all()
      a.left = a.units
      const after = all()
      const last = refills.at(-1)
      if (last?.at === a.reset) last.after = after
      else refills.push({ at: a.reset, before, after })
      a.reset += WEEK_H * HOUR_MS
    }
    for (const [k, a] of held.entries()) requiredAt(hourly, k).left.push(a.left)
    if (h % 24 === 23) left.push(all())
  }
  return { left, expired, runsOut, first, hourly, refills }
}

/** One account's lines with a weekly percent, oldest first. */
const seriesOf = (lines: readonly SampleLine[], id: string): SampleLine[] =>
  lines.filter((l) => l.id === id && l.w !== null).sort((p, q) => p.ts - q.ts)

/** The weekly percent a sample stands for at `t`: 0 once the reset it names has passed. */
const usedAt = (l: SampleLine, t: number): number =>
  l.w_reset !== null && l.w_reset * 1000 <= t ? 0 : Math.min(100, l.w ?? 0)

/** Reads a series at rising times: the used percent by the newest sample of each time, null before the first. */
const reader = (series: readonly SampleLine[]) => {
  let next = 0
  return (t: number): number | null => {
    while ((series[next]?.ts ?? Infinity) <= t) next++
    const l = series[next - 1]
    return l ? usedAt(l, t) : null
  }
}

/** What all accounts had left every six hours of the last `days` days, from the newest sample of each at that time. */
function pastLeft(i: PoolInput, days: number, leftNow: number): Pool['past'] {
  const byAccount = i.accounts.map((a) => ({ units: a.units, used: reader(seriesOf(i.lines, a.id)) }))
  const out: Pool['past'] = []
  for (let t = i.nowMs - days * DAY_MS; t < i.nowMs; t += 6 * HOUR_MS) {
    let left = 0
    let known = true
    for (const a of byAccount) {
      const used = a.used(t)
      if (used === null) known = false
      else left += (a.units * (100 - used)) / 100
    }
    if (known) out.push({ at: iso(t), left: round2(left) })
  }
  return [...out, { at: iso(i.nowMs), left: leftNow }]
}

/** The times in the days ahead at which the factor in force is another one. */
const changesAhead = (list: readonly Factor[], from: number, to: number): Pool['changes'] =>
  [...new Set(list.flatMap((f) => [f.from, f.to]))]
    .filter((at) => at > from && at < to && factorAt(list, at) !== factorAt(list, at - 1))
    .sort((a, b) => a - b)
    .map((at) => ({ at: iso(at), factor: factorAt(list, at) }))

/** The units used per day in the basis, at factor 1, or why too few days are known to say. */
function paceOf(
  i: PoolInput,
): { basis: number; perDay: Pool['per_day']; reason: null } | { basis: null; perDay: null; reason: string } {
  const ids = new Set(i.accounts.map((a) => a.id))
  const first = i.lines.reduce((m, l) => (ids.has(l.id) && l.w !== null ? Math.min(m, l.ts) : m), Infinity)
  const have = Math.floor((i.nowMs - first) / DAY_MS)
  if (!(have >= POOL_MIN_DAYS))
    return {
      basis: null,
      perDay: null,
      reason: `${Math.max(0, have) || 0} whole days of samples, ${POOL_MIN_DAYS} are needed`,
    }
  const basis = Math.min(have, POOL_BASIS_DAYS)
  const used = dailyUse({ ...i, factors: i.factors.list, days: basis }).sort((a, b) => a - b)
  return {
    basis,
    perDay: { quiet: quantile(used, 0.25), usual: quantile(used, 0.5), busy: quantile(used, 0.75) },
    reason: null,
  }
}

/** The pool's forecast, or why there is none (fewer than seven days of samples, no account). */
export function forecastPool(i: PoolInput): PoolResult {
  if (!i.accounts.length) return { pool: null, reason: 'no account takes work' }
  const pace = paceOf(i)
  if (!pace.perDay) return { pool: null, reason: pace.reason }
  const { basis, perDay } = pace
  const run = (rate: number) =>
    simulatePool({
      nowMs: i.nowMs,
      accounts: i.accounts,
      factors: i.factors.list,
      perDay: rate,
      days: POOL_AHEAD_DAYS,
    })
  const [quiet, usual, busy] = [run(perDay.quiet), run(perDay.usual), run(perDay.busy)]
  const units = i.accounts.reduce((s, a) => s + a.units, 0)
  const band = (low: number, mid: number, high: number): Band => ({
    low: round2(low),
    usual: round2(mid),
    high: round2(high),
  })
  const leftNow = round2(i.accounts.reduce((s, a) => s + heldOf(a, i.nowMs).left, 0))
  return {
    reason: null,
    pool: {
      method: POOL_METHOD,
      units,
      accounts: i.accounts.length,
      basis_days: basis,
      per_day: { quiet: round2(perDay.quiet), usual: round2(perDay.usual), busy: round2(perDay.busy) },
      week_percent: Math.round((perDay.usual * 7 * 100) / units),
      left_now: leftNow,
      past: pastLeft(i, POOL_BASIS_DAYS, leftNow),
      changes: changesAhead(i.factors.list, i.nowMs, i.nowMs + POOL_AHEAD_DAYS * DAY_MS),
      each: i.accounts.map((a, k) => {
        const h = heldOf(a, i.nowMs)
        const own = requiredAt(usual.first, k)
        return {
          id: a.id,
          units: a.units,
          used: Math.round(((a.units - h.left) / a.units) * 100),
          reset: h.reset === null ? null : iso(h.reset),
          unused: h.reset === null ? 0 : Math.round((own.unused / a.units) * 100),
          full_at: own.fullAt === null ? null : iso(own.fullAt),
        }
      }),
      days: usual.left.map((mid, d) => ({
        at: iso(i.nowMs + (d + 1) * DAY_MS),
        factor: round2(meanFactor(i.factors.list, i.nowMs + d * DAY_MS, i.nowMs + (d + 1) * DAY_MS)),
        left: band(requiredAt(busy.left, d), mid, requiredAt(quiet.left, d)),
      })),
      // the resets are at the same times whatever the pace, so the three runs list them in the same order
      expiring: usual.expired.map((e, k) => ({
        at: iso(e.at),
        ...band(requiredAt(busy.expired, k).units, e.units, requiredAt(quiet.expired, k).units),
      })),
      runs_out: {
        usual: usual.runsOut === null ? null : iso(usual.runsOut),
        busy: busy.runsOut === null ? null : iso(busy.runsOut),
      },
      warning: i.factors.warning,
    },
  }
}

export const LINES_AHEAD_DAYS = 14

/** One account over time: its weekly percent used by the hour, and each fall to zero at its exact time. */
export interface AccountLine {
  id: string
  /** from `start`, one value an hour; the one at `now` is the reading in force, the ones after it the usual pace. Null: not known */
  used: (number | null)[]
  resets: { at: string; before: number }[]
}

export interface PoolLines {
  at: string
  start: string
  step_h: number
  /** the place of `at` in every `used` */
  now: number
  accounts: AccountLine[]
  /** the accounts of the pool together; a reset drops it from `before` to `after`. Null: no account takes work */
  all: { used: (number | null)[]; resets: { at: string; before: number; after: number }[] } | null
  /** why nothing is forecast, null when it is */
  reason: string | null
}

const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * Every account's past (`POOL_BASIS_DAYS`) and forecast (`LINES_AHEAD_DAYS`, the usual pace of `forecastPool`) by the
 * hour. An account that is not in the pool has its past only.
 */
export function poolLines(i: PoolInput & { others: readonly string[] }): PoolLines {
  const from = i.nowMs - POOL_BASIS_DAYS * DAY_MS
  const nowAt = POOL_BASIS_DAYS * 24
  const times = Array.from({ length: nowAt }, (_, h) => from + h * HOUR_MS)
  const pace = i.accounts.length ? paceOf(i) : { perDay: null, reason: 'no account takes work' }
  const ahead = pace.perDay
    ? simulatePool({
        nowMs: i.nowMs,
        accounts: i.accounts,
        factors: i.factors.list,
        perDay: pace.perDay.usual,
        days: LINES_AHEAD_DAYS,
      })
    : null

  const units = i.accounts.reduce((s, a) => s + a.units, 0)
  /** the pool's used percent from what is left: the figure `pool.past` and `left_now` give, over `units` */
  const allUsed = (left: number) => round2(100 - (round2(left) * 100) / units)
  const pooled = i.accounts.map((a) => ({ a, series: seriesOf(i.lines, a.id), held: heldOf(a, i.nowMs) }))
  const allAt = (t: number): number | null => {
    let left = 0
    for (const p of pooled) {
      const used = reader(p.series)(t)
      if (used === null) return null
      left += (p.a.units * (100 - used)) / 100
    }
    return allUsed(left)
  }

  const pastResets = (series: SampleLine[], id: string) => {
    const seen = replayAccount(id, series).resets.map((e) => ({ at: e.at, before: e.weekly ?? 0 }))
    // a reset that has passed with no sample since is in no ledger yet: the line falls at it all the same
    const last = series.findLast((l) => l.ts <= i.nowMs)
    const due = last?.w_reset ? last.w_reset * 1000 : null
    if (last && due !== null && due > last.ts && due <= i.nowMs) seen.push({ at: due, before: last.w ?? 0 })
    return seen.filter((r) => r.at > from && r.at <= i.nowMs)
  }
  const past = [...i.accounts.map((a) => a.id), ...i.others].map((id) => {
    const series = seriesOf(i.lines, id)
    return { id, series, resets: pastResets(series, id) }
  })

  const accounts = past.map(({ id, series, resets }): AccountLine => {
    const read = reader(series)
    const k = i.accounts.findIndex((a) => a.id === id)
    const held = pooled[k]?.held
    const unit = i.accounts[k]?.units ?? 1
    const own = ahead?.hourly[k]
    const percent = (left: number) => round1(((unit - left) * 100) / unit)
    const known = (n: number | null) => (n === null ? null : round1(n))
    return {
      id,
      used: [
        ...times.map((t) => known(read(t))),
        held ? percent(held.left) : known(read(i.nowMs)),
        ...(own?.left.map(percent) ?? []),
      ],
      resets: [
        ...resets.map((r) => ({ at: iso(r.at), before: round1(Math.min(100, r.before)) })),
        ...(own?.resets.map((r) => ({ at: iso(r.at), before: percent(r.left) })) ?? []),
      ],
    }
  })

  if (!i.accounts.length)
    return { at: iso(i.nowMs), start: iso(from), step_h: 1, now: nowAt, accounts, all: null, reason: pace.reason }

  const fallen = [...new Set(past.slice(0, i.accounts.length).flatMap((p) => p.resets.map((r) => r.at)))]
    .sort((a, b) => a - b)
    .flatMap((at) => {
      const before = allAt(at - 1)
      const after = allAt(at)
      return before === null || after === null ? [] : [{ at: iso(at), before, after }]
    })
  return {
    at: iso(i.nowMs),
    start: iso(from),
    step_h: 1,
    now: nowAt,
    accounts,
    all: {
      used: [
        ...times.map(allAt),
        allUsed(pooled.reduce((s, p) => s + p.held.left, 0)),
        ...(ahead
          ? Array.from({ length: LINES_AHEAD_DAYS * 24 }, (_, h) =>
              allUsed(ahead.hourly.reduce((s, a) => s + requiredAt(a.left, h), 0)),
            )
          : []),
      ],
      resets: [
        ...fallen,
        ...(ahead?.refills.map((r) => ({ at: iso(r.at), before: allUsed(r.before), after: allUsed(r.after) })) ?? []),
      ],
    },
    reason: pace.reason,
  }
}
