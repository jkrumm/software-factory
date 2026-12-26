// Cross-machine session health for the wake check (packages/accounts/docs/accounts.md §Health).
// Pure grading: callers pass the parsed `usage --json` / `expiry --json` of one machine.

export type HealthState = 'ok' | 'warn' | 'fail'

export interface HealthRow {
  machine: string
  id: string
  check: 'reach' | 'login' | 'quota'
  state: HealthState
  detail: string
  /** shell command that repairs it, run on the MacBook; null when nothing to run */
  fix: string | null
  /** transport the peer's data came over; absent for the local machine */
  via?: 'core' | 'ssh'
  /** login rows: when the login ends (ISO time) and the days left as the expiry check read them; absent when unreadable */
  ends_at?: string
  days_left?: number
  /** a reach row of the peer: when the run of failed calls began (ISO time) */
  since?: string
}

interface UsageAcct {
  id: string
  /** false: the account was removed or not yet verified, so it is not graded; absent (an older peer) = graded */
  enabled?: boolean
  auth_ok: boolean
  /** Present only while the usage endpoint refuses the subscription with HTTP 403 (`usage --json`'s `blocked`). */
  blocked?: { since_s: number; detail: string | null } | null
  age_s: number | null
  /** How the last usage-endpoint call of this machine ended (`usage --json`'s `endpoint`); absent or null = not recorded (an older peer). */
  endpoint?: { outcome: string; status: number | null } | null
}
interface ExpiryAcct {
  id: string
  severity: string
  days_left: number | null
  expired: boolean
  refresh_expires_at: number | null
}
/** A sample older than this while the login claims to be fine: the quota row says why, from the last endpoint call. */
export const STALE_QUOTA_S = 6 * 3600

/** The end of a login as the row carries it; nothing when the check could not read one. */
const endsOf = (exp: ExpiryAcct | undefined): Pick<HealthRow, 'ends_at' | 'days_left'> =>
  exp && exp.refresh_expires_at !== null
    ? {
        ends_at: new Date(exp.refresh_expires_at).toISOString(),
        ...(exp.days_left === null ? {} : { days_left: exp.days_left }),
      }
    : {}

const relogin = (machine: string, id: string) => `claude-relogin ${id} --machine ${machine}`

/** Why an account has no recent quota sample, and whether a re-login is the repair: only an auth error of the endpoint call itself points at the token. */
function whyNoSample(e: UsageAcct['endpoint']): { why: string; relogin: boolean } {
  switch (e?.outcome) {
    case 'auth':
      return { why: `token rejected: usage endpoint HTTP ${e.status ?? '401'}`, relogin: true }
    case 'no-token':
      return { why: 'no readable token in the Keychain', relogin: true }
    case 'no-weekly':
      return { why: 'the usage endpoint answered with no weekly window', relogin: false }
    case 'ok':
      return { why: 'the last usage endpoint call succeeded; no refresh has run since', relogin: false }
    case 'http':
      return { why: `usage endpoint HTTP ${e.status}`, relogin: false }
    case 'unreachable':
      return { why: 'usage endpoint unreachable', relogin: false }
    default:
      return { why: 'no usage endpoint call on record', relogin: false }
  }
}

/** `fix` is the repair hint of a row for an account id (default: the owner's `claude-relogin`); null = none. */
export function gradeMachine(
  machine: string,
  d: {
    usage: { default_account?: string; accounts: UsageAcct[] } | null
    expiry: { accounts: ExpiryAcct[] } | null
    via?: 'core' | 'ssh'
  },
  fix: (id: string) => string | null = (id) => relogin(machine, id),
): HealthRow[] {
  if (!d.usage) return [{ machine, id: '-', check: 'reach', state: 'fail', detail: 'unreachable', fix: null }]
  const rows: HealthRow[] = []
  const via = d.via
  const hint = via ? ` (via ${via})` : ''
  const dflt = d.usage.default_account ?? 'iu'
  for (const a of d.usage.accounts.filter((u) => u.enabled !== false)) {
    const exp = d.expiry?.accounts.find((e) => e.id === a.id)
    if (!a.auth_ok) {
      rows.push({
        machine,
        id: a.id,
        check: 'login',
        state: a.id === dflt ? 'fail' : 'warn',
        detail: 'logged out',
        fix: fix(a.id),
      })
    } else if (exp && exp.refresh_expires_at !== null && exp.severity !== 'PASS') {
      const detail = exp.expired ? 'login expired' : `login ends in ${exp.days_left} d`
      rows.push({
        machine,
        id: a.id,
        check: 'login',
        state: exp.severity === 'FAIL' ? 'fail' : 'warn',
        detail,
        fix: fix(a.id),
        ...endsOf(exp),
      })
    } else if (exp?.severity === 'PASS' && exp.days_left !== null) {
      rows.push({
        machine,
        id: a.id,
        check: 'login',
        state: 'ok',
        detail: `${exp.days_left} d left`,
        fix: null,
        ...endsOf(exp),
      })
    } else {
      // No readable expiry (Keychain unreadable over ssh, entry missing, check failed): never "ok" without data.
      rows.push({
        machine,
        id: a.id,
        check: 'login',
        state: 'warn',
        detail: `login expiry unreadable${hint}`,
        fix: null,
      })
    }
    if (a.auth_ok && a.blocked) {
      // the account is closed to every lane here: a login is fine, the subscription behind it is not (a re-login does not help)
      rows.push({
        machine,
        id: a.id,
        check: 'quota',
        state: 'fail',
        detail: `subscription blocked: usage endpoint HTTP 403${a.blocked.detail ? ` (${a.blocked.detail})` : ''}, closed to every lane${hint}`,
        fix: null,
      })
    } else if (a.auth_ok && a.age_s !== null && a.age_s > STALE_QUOTA_S) {
      const { why, relogin: reloginHelps } = whyNoSample(a.endpoint)
      rows.push({
        machine,
        id: a.id,
        check: 'quota',
        state: 'warn',
        detail: `no quota sample for ${Math.round(a.age_s / 3600)} h (${why})`,
        fix: reloginHelps ? fix(a.id) : null,
      })
    }
  }
  return via ? rows.map((r) => ({ ...r, via })) : rows
}

/** Stable signature of the non-ok rows: the notifier only speaks again when it changes. */
export const healthSignature = (rows: HealthRow[]) =>
  rows
    .filter((r) => r.state !== 'ok')
    .map((r) => `${r.machine}/${r.id}/${r.check}/${r.state}`)
    .sort()
    .join('|')

export const worst = (rows: HealthRow[]): HealthState =>
  rows.some((r) => r.state === 'fail') ? 'fail' : rows.some((r) => r.state === 'warn') ? 'warn' : 'ok'
