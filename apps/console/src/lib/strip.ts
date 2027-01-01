import { format } from './format.ts'
import type { ReadAccountQuota } from '@software-factory/contract'
import { meterTone, type Tone } from '../components/kit/tone.ts'

const clampPct = (used: number): number => Math.min(Math.max(Math.round(used), 0), 100)

/** One account on the strip: the weekly share first; null when the account has no reading. */
export interface AccountMeter {
  account: string
  weeklyPct: number | null
  /** graphite until 75 %, warn from there, bad from 90 % or at the limit */
  tone: Tone
  /** the reading is old, or the account is at its limit */
  note: string | null
}

/** The account is stopped at its limit right now. */
export const isExhausted = (quota: Pick<ReadAccountQuota, 'exhaustedUntil'>, now: Date): boolean =>
  quota.exhaustedUntil !== null && new Date(quota.exhaustedUntil) > now

/** A used share rounded to a whole percent and kept within 0 to 100; null stays null. */
export const usedPct = (used: number | null): number | null => (used === null ? null : clampPct(used))

export function accountMeter(quota: ReadAccountQuota, now: Date): AccountMeter {
  const weeklyPct = usedPct(quota.weeklyUsed)
  const exhausted = isExhausted(quota, now)
  return {
    account: quota.account,
    weeklyPct,
    tone: exhausted ? 'bad' : weeklyPct === null ? 'neutral' : meterTone(weeklyPct / 100),
    note: exhausted ? `at its limit until ${resetWords(quota.exhaustedUntil, now)}` : quota.fresh ? null : 'stale',
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A reset in the owner's words and local time: "09:10" within a day, "Wednesday 16:00" after; "none" for no window.
 * `dated` names the day always, so the two ends of a range never read as a bare time beside a dated one.
 */
export function resetWords(iso: string | null, now: Date, weekday: 'long' | 'short' = 'long', dated = false): string {
  if (iso === null) return 'none'
  const at = new Date(iso)
  const time = format.time(at, { hour: '2-digit', minute: '2-digit' })
  if (!dated && at.getTime() - now.getTime() < DAY_MS) return time
  return `${format.date(at, 'weekday', { weekday })} ${time}`
}
