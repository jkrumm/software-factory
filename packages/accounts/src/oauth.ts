// The usage endpoint adapter: one read-only GET with the account's own token (packages/accounts/docs/accounts.md §Sources of a sample).
import { type Sample, isNum, sampleFromClaudeJson } from './policy.ts'
import type { HttpGet } from './ports.ts'

export const OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** Same request shape as scripts/fetch_usage.py fetch(). */
export const oauthUsageHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  'anthropic-beta': 'oauth-2025-04-20',
  Accept: 'application/json',
})
export const OAUTH_TIMEOUT_MS = 10_000

/**
 * Parse the `GET /api/oauth/usage` body (`five_hour` / `seven_day` with `utilization` percent + ISO `resets_at`); a window it
 * omits stays null. `limits[]` and `weekly_scoped_shares[]` are kept as the endpoint gives them, stamped with the fetch time.
 * A body with no `seven_day` (the ultra plan's) carries its weekly figure in the `weekly_all` limit: that becomes the weekly
 * window (`w_src: 'limits'`), so an answered call is a sample.
 */
export function sampleFromOAuthUsage(json: unknown, nowMs: number): Sample | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const j = json as Record<string, unknown>
  // a window counts only with a numeric utilization and a string resets_at; anything else is dropped (null)
  const window = (v: unknown): { utilization?: number; resets_at?: unknown } | null => {
    const w = v as { utilization?: unknown; resets_at?: unknown } | null
    return w && typeof w === 'object' && typeof w.utilization === 'number' && typeof w.resets_at === 'string'
      ? { utilization: w.utilization, resets_at: w.resets_at }
      : null
  }
  const objects = (v: unknown) =>
    Array.isArray(v)
      ? (v.filter((e) => !!e && typeof e === 'object' && !Array.isArray(e)) as Record<string, unknown>[])
      : null
  const limits = objects(j.limits)
  const weeklyAll = limits?.find((l) => l.kind === 'weekly_all')
  const seven = window(j.seven_day)
  const fromLimit =
    !seven && weeklyAll && isNum(weeklyAll.percent) && typeof weeklyAll.resets_at === 'string'
      ? { utilization: weeklyAll.percent, resets_at: weeklyAll.resets_at }
      : null
  const base = sampleFromClaudeJson(
    {
      cachedUsageUtilization: {
        fetchedAtMs: nowMs,
        utilization: { five_hour: window(j.five_hour), seven_day: seven ?? fromLimit },
      },
    },
    'oauth',
  )
  const sample = base && fromLimit ? { ...base, w_src: 'limits' } : base
  if (!sample || !limits) return sample
  const shares = objects(j.weekly_scoped_shares)
  return { ...sample, limits, ...(shares ? { scoped_shares: shares } : {}), limits_ts: nowMs }
}

/** `Retry-After` in seconds: integer seconds, or an HTTP date (a past one is 0); anything else is null. */
export function retryAfterSeconds(header: string | null, nowMs: number): number | null {
  const v = header?.trim() ?? ''
  if (/^\d+$/.test(v)) return Number(v)
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(v)) return null
  const at = Date.parse(v)
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - nowMs) / 1000))
}

const EXCERPT_MAX = 200

/**
 * A short, non-secret excerpt of an error body of the shape `{"error":{"type","message"}}`: `type: message`, the message cut at
 * 200 characters, control characters made spaces, the account's own token (should a body echo it) removed. Null when the
 * body has neither.
 */
export function errorExcerpt(json: unknown, token: string): string | null {
  const e = (json as { error?: unknown } | null)?.error
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null
  const { type, message } = e as { type?: unknown; message?: unknown }
  const clean = (v: unknown) =>
    typeof v === 'string'
      ? Array.from(v.replaceAll(token, '[token]'), (c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c))
          .join('')
          .replace(/ {2,}/g, ' ')
          .trim()
      : ''
  const t = clean(type).slice(0, 60)
  const m = clean(message).slice(0, EXCERPT_MAX)
  return t && m ? `${t}: ${m}` : t || m || null
}

/** The real HttpGet: a hard timeout, no redirects, an unreadable body is just "no sample". */
export const httpGet: HttpGet = async (url, headers, timeoutMs) => {
  const r = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  let json: unknown = null
  try {
    json = JSON.parse(await r.text())
  } catch {
    // an unreadable body is just "no sample"
  }
  return { status: r.status, json, retryAfterS: retryAfterSeconds(r.headers.get('retry-after'), Date.now()) }
}

export interface UsageDeps {
  httpGet: HttpGet
  now: () => number
  log?: (msg: string) => void
}

/** One GET of the usage endpoint; the status is kept so the caller can tell an expired token (401) and a rate limit (429) from the rest. */
export async function fetchUsage(
  d: UsageDeps,
  id: string,
  token: string,
): Promise<{ sample: Sample | null; status: number | null; retryAfterS: number | null; detail: string | null }> {
  try {
    const r = await d.httpGet(OAUTH_USAGE_URL, oauthUsageHeaders(token), OAUTH_TIMEOUT_MS)
    const sample = r.status === 200 ? sampleFromOAuthUsage(r.json, d.now()) : null
    const detail = r.status === 200 ? null : errorExcerpt(r.json, token)
    if (!sample)
      d.log?.(`refresh ${id}: usage endpoint gave no sample (HTTP ${r.status}${detail ? `: ${detail}` : ''})`)
    return { sample, status: r.status, retryAfterS: r.retryAfterS ?? null, detail }
  } catch (e) {
    d.log?.(`refresh ${id}: usage endpoint failed: ${e instanceof Error ? e.name : typeof e}`) // name only: never echo a message that could carry request details
    return { sample: null, status: null, retryAfterS: null, detail: null }
  }
}
