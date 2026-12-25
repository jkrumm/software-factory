#!/usr/bin/env bun
// The pool's forecast against what happened (packages/accounts/docs/accounts.md §Pool): made as of seven days ago from the
// samples before that time, then compared day by day with what the accounts really had left.
// `bun packages/accounts/scripts/pool-replay.ts [--days <n>]` (default 7), reading this machine's registry and sample log.
import { shippedFactors } from '../src/factors.ts'
import { replayAccount } from '../src/history.ts'
import { readSampleLines } from '../src/history-store.ts'
import { historyDir } from '../src/paths.ts'
import { accountUnits } from '../src/policy.ts'
import { type PoolAccount, forecastPool } from '../src/pool.ts'
import { liveAccounts } from '../src/read.ts'
import { loadRegistry } from '../src/registry.ts'
import { inPool } from '../src/status.ts'

const DAY_MS = 24 * 3600_000
const at = process.argv.indexOf('--days')
const days = at > 0 ? Number(process.argv[at + 1]) : 7
const now = Date.now()
const reg = loadRegistry()
const lines = readSampleLines(historyDir(), { sinceMs: now - 60 * DAY_MS })
const live = liveAccounts(reg, now)

/** Every enabled account as the log showed it at `t`. */
const accountsAt = (t: number): PoolAccount[] =>
  Object.entries(reg.accounts).flatMap(([id, a]) => {
    // the same accounts status counts today: the log does not say which login or subscription worked back then
    if (!inPool(live.reg, live.cache, live.views, id)) return []
    const week = replayAccount(
      id,
      lines.filter((l) => l.ts <= t),
    ).week
    const held = week.at(-1)
    return [{ id, units: accountUnits(a).weekly, w: held?.w ?? null, wReset: held?.w_reset ?? null }]
  })
const leftAt = (t: number) =>
  accountsAt(t).reduce((s, a) => {
    const over = a.wReset !== null && a.wReset * 1000 <= t
    return s + (a.units * (100 - (over ? 0 : Math.min(100, a.w ?? 0)))) / 100
  }, 0)

const from = now - days * DAY_MS
const r = forecastPool({
  nowMs: from,
  accounts: accountsAt(from),
  lines: lines.filter((l) => l.ts <= from),
  factors: shippedFactors(),
})
if (!r.pool) throw new Error(`no forecast as of ${new Date(from).toISOString()}: ${r.reason}`)
let inside = 0
console.log(`as of ${new Date(from).toISOString()}, per day at factor 1: ${JSON.stringify(r.pool.per_day)}`)
console.log('|day ends (UTC)|factor|low|usual|high|real|inside|\n|-|-|-|-|-|-|-|')
for (const d of r.pool.days.slice(0, days)) {
  const real = Math.round(leftAt(Date.parse(d.at)) * 100) / 100
  const hit = real >= d.left.low - 0.005 && real <= d.left.high + 0.005
  if (hit) inside++
  console.log(
    `|${d.at.slice(0, 16)}|${d.factor}|${d.left.low}|${d.left.usual}|${d.left.high}|${real}|${hit ? 'yes' : 'no'}|`,
  )
}
console.log(`inside the band: ${inside} of ${days} days`)
