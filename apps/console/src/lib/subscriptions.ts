import type { AccountRow, AccountsPool, AccountsView, Kpi } from '@software-factory/contract'
import { limitsOf, modeLabel, modeUntil, quotaAtReset } from './accounts.ts'
import { format } from './format.ts'
import { resetWords } from './strip.ts'

// The Subscriptions page's words and figures. The forecast is `packages/accounts`' pool; this file only words it and
// lines it up with the accounts.

const HOUR = 3_600_000
const WEEK = 168 * HOUR
/** Under this share of its week an account is fine: a few points left over are no news. */
const UNUSED_NEWS = 10
const FULL = 99.5

export type Word = 'fine' | 'unused' | 'full' | 'short' | 'none' | 'paused' | 'open'

export interface SubscriptionRow {
  id: string
  plan: string
  units: number
  /** the week used now; null with no reading */
  used: number | null
  /** the week used when it resets, at the usual pace; null: no forecast */
  ahead: number | null
  /** where even use would stand now */
  even: number | null
  word: Word
  words: string
  reset: string | null
  /** when a dead reading was taken: its figure is drawn grey */
  readAt: string | null
  account: AccountRow
}

const day = (iso: string): string => format.date(new Date(iso), 'day', { month: 'long', weekday: undefined })
/** A time ahead in words: the weekday while it names one day only, the date beside it past that. */
const when = (iso: string, now: Date): string =>
  new Date(iso).getTime() - now.getTime() < 6 * 24 * HOUR
    ? resetWords(iso, now, 'long', true)
    : resetWords(iso, now, 'long', true).replace(' ', ` ${day(iso)} `)

/** A week that is only forecast to fill says from when, so the word never denies the figure beside it. */
const fullWords = (used: number, from: string | null, now: Date): string =>
  used >= FULL || from === null ? 'Full and others have room' : `Full from ${when(from, now)}, others have room`

/** The weekly window of an account: percent used, reset and when the sample was taken. */
function weekly(account: AccountRow, at: string): { used: number | null; reset: string | null; read: string | null } {
  const limit = limitsOf(account).find((l) => l.key === 'weekly_all')
  const raw = account.limits.find((l) => l.kind === 'weekly_all')
  const age = typeof raw?.age_s === 'number' ? raw.age_s : null
  return {
    used: limit?.percent ?? null,
    reset: limit?.resetsAt ?? null,
    read: age === null ? null : new Date(new Date(at).getTime() - age * 1000).toISOString(),
  }
}

const evenUse = (reset: string | null, now: Date): number | null => {
  if (reset === null) return null
  const left = new Date(reset).getTime() - now.getTime()
  return left <= 0 || left > WEEK ? null : Math.round((1 - left / WEEK) * 100)
}

function rowOf(view: AccountsView, account: AccountRow, now: Date): SubscriptionRow {
  const week = weekly(account, view.at)
  const base = {
    id: account.id,
    plan: account.plan,
    units: account.units.weekly,
    used: week.used,
    ahead: null,
    even: evenUse(week.reset, now),
    reset: week.reset,
    readAt: null,
    account,
  }
  // a dead reading keeps its figure, says when it was taken and forecasts nothing
  if (!account.auth_ok || !account.fresh || week.used === null)
    return { ...base, even: null, word: 'none', words: 'No reading', readAt: week.read }
  const ahead = view.pool?.each.find((e) => e.id === account.id)
  const full = week.used >= FULL || (ahead !== undefined && ahead.full_at !== null)
  if (full) {
    const out = view.pool?.runs_out.usual ?? null
    const short = out !== null && ahead !== undefined && ahead.reset !== null && out < ahead.reset
    return {
      ...base,
      ahead: ahead ? 100 : null,
      word: short ? 'short' : 'full',
      words: short ? 'Short' : !view.pool ? 'Full' : fullWords(week.used, ahead?.full_at ?? null, now),
    }
  }
  if (account.mode.kind === 'paused') return { ...base, word: 'paused', words: modeLabel(account.mode) }
  if (ahead === undefined) return { ...base, word: 'open', words: 'No forecast' }
  const used = 100 - ahead.unused
  return ahead.unused >= UNUSED_NEWS
    ? { ...base, ahead: used, word: 'unused', words: `${ahead.unused} % goes unused` }
    : { ...base, ahead: used, word: 'fine', words: 'Fine' }
}

/** One row per account in service, the soonest reset first; one with no reset stands last. */
export const subscriptionRows = (view: AccountsView, now: Date): SubscriptionRow[] =>
  view.accounts
    .filter((account) => account.enabled)
    .map((account) => rowOf(view, account, now))
    .toSorted((a, b) => (a.reset ?? '9').localeCompare(b.reset ?? '9') || a.id.localeCompare(b.id))

/** The percent of this week that will expire unused, over every account with a reset ahead. */
function unusedShare(pool: AccountsPool): number {
  const running = pool.each.filter((e) => e.reset !== null)
  const units = running.reduce((sum, e) => sum + e.units, 0)
  return units === 0 ? 0 : Math.round(running.reduce((sum, e) => sum + e.units * e.unused, 0) / units)
}

/** The page's answer in one or two sentences. */
export function sentence(view: AccountsView, now: Date): string {
  const { pool } = view
  if (!pool) return `No forecast yet: ${view.pool_reason ?? 'the accounts were not read'}.`
  // every weekly reset of the days ahead, so a run out past the first ones still has its end
  const after = (at: string) =>
    pool.expiring
      .map((reset) => reset.at)
      .filter((reset) => reset > at)
      .toSorted()[0]
  if (pool.left_now <= 0.005) {
    const back = after(now.toISOString())
    const all = pool.accounts === 1 ? 'The account is' : `All ${pool.accounts} are`
    return back === undefined ? `${all} full.` : `${all} full until ${when(back, now)}.`
  }
  const out = pool.runs_out.usual
  if (out !== null) {
    const back = after(out)
    return back === undefined ? `Full from ${when(out, now)}.` : `Full from ${when(out, now)} to ${when(back, now)}.`
  }
  const change = pool.changes[0]
  const enough = change ? `Enough until ${day(change.at)}.` : 'Enough for the next four weeks.'
  const unused = unusedShare(pool)
  return unused >= UNUSED_NEWS ? `${enough} About ${unused}\u00a0% of this week will go unused.` : enough
}

/** What a dated change means, on the chart. */
export const changeWords = (change: AccountsPool['changes'][number]): string =>
  `${day(change.at)}: usage counts ${change.factor === 1 ? 'in full' : `${change.factor} times`}`

export interface ChartPoint {
  at: Date
  past: number | null
  usual: number | null
  low: number | null
  high: number | null
}

/** How far ahead the chart draws: as far as it looks back. */
const AHEAD_DAYS = 14

/** What is left in all, as the percent of one full week of every account together. */
export function chartPoints(pool: AccountsPool): ChartPoint[] {
  const share = (units: number) => (pool.units === 0 ? 0 : Math.round((units / pool.units) * 1000) / 10)
  const past = pool.past
    .slice(0, -1)
    .map((p) => ({ at: new Date(p.at), past: share(p.left), usual: null, low: null, high: null }))
  const now = new Date(pool.past.at(-1)?.at ?? Date.now())
  const here = share(pool.left_now)
  return [
    ...past,
    { at: now, past: here, usual: here, low: here, high: here },
    ...pool.days.slice(0, AHEAD_DAYS).map((d) => ({
      at: new Date(d.at),
      past: null,
      usual: share(d.left.usual),
      low: share(d.left.low),
      high: share(d.left.high),
    })),
  ]
}

export interface Standing {
  key: string
  words: string
  ends: string
}

/** What holds by itself and ends by itself: the modes in force and the accounts that open again, each with its end. */
export function doneWithoutYou(view: AccountsView, now: Date): Standing[] {
  return view.accounts
    .filter((account) => account.enabled)
    .flatMap((account) => {
      const { mode, closed } = account
      const lines: Standing[] = []
      if (mode.kind !== 'normal' && mode.until !== null)
        lines.push({
          key: `${account.id}/mode`,
          words: `${account.id}: ${modeLabel(mode)}${mode.why ? `, ${mode.why}` : ''}`,
          ends: modeUntil(mode, now),
        })
      if (closed?.opens_at)
        lines.push({
          key: `${account.id}/closed`,
          words: `${account.id} takes no work: ${closed.why}`,
          ends: `until ${resetWords(closed.opens_at, now, 'short')}`,
        })
      return lines
    })
}

/** An offer that runs, as its line above the rows. */
export const offerWords = (offer: NonNullable<AccountsView['offers']>[number]): { words: string; ends: string } => ({
  words: offer.used.length === 0 ? offer.note : `${offer.note} Used on ${offer.used.join(', ')}.`,
  ends: `until ${day(offer.to)}`,
})

/** The view of an old reading: what was read stays, every forecast goes, so no part of the page words or draws one. */
export const withoutForecast = (view: AccountsView): AccountsView => ({
  ...view,
  pool: null,
  pool_reason: 'the accounts were not read again',
})

/** Quota used at reset in words; nothing is weighted here. */
export function quotaWords(kpis: readonly Pick<Kpi, 'key' | 'beside'>[]): string {
  const found = quotaAtReset(kpis)
  if (found === null) return 'no reset in 7 days'
  if ('unread' in found) return found.unread
  return `${Math.round(found.share * 100)} % over ${found.resets} ${found.resets === 1 ? 'reset' : 'resets'}`
}
