// The picker's rule (packages/accounts/docs/accounts.md §The picker, rule v1.9) as pure functions over a snapshot of the registry, the
// quota samples, the marks and the clock. No file, process, network or clock access lives here: the adapters sit behind
// the ports in ports.ts and the files in registry.ts and store.ts, so a test (or a simulation) hands in the snapshot.
import { type LoadModel, MEASURED, sessionRatio } from './load-model.ts'
import { required, requiredAt } from './required.ts'

/** Account whose config dir is the default ~/.claude (CLAUDE_CONFIG_DIR unset). */
export const DEFAULT_ACCOUNT_ID = 'iu'
/** pick() result when no account is usable: the caller spills to its IU path (not an account id). */
export const SPILL = 'spill'
/** The rule's name as the ledger and `status` carry it: v1.9, the modes of registry v2 (v1.10), the interactive behind step (v1.11). */
export const RULE_VERSION = 'v1.11'
export const SESSION_MAX = 90
/** 5h% from which an account only takes work when nothing cooler is eligible (SESSION_MAX stays the hard stop). */
export const SESSION_SOFT_MAX = 80
/** Home 5h% from which the session move ignores the other's weekly pace: a filling 5h window is a wall, over-pace weekly only a preference. */
export const SESSION_PRESSURE = 60
export const WEEKLY_MAX = 95
/** Weekly ceiling while the window resets within EXPIRING_S: the last points are use-it-or-lose-it, so squeeze them. */
export const WEEKLY_MAX_EXPIRING = 98
/** Weekly ceiling in the last FINAL_S before the reset: nothing left to protect, so the window is run to the wall. */
export const WEEKLY_MAX_FINAL = 100
export const FINAL_S = 3 * 3600
export const FRESH_MS = 10 * 60_000
/** A reading up to this old is `aging`, beyond it `stale` (`freshnessOf`; the picker's eligibility is STALE_OK_MS). */
export const AGING_MS = 30 * 60_000
/** 5 h reset times this close are one window (the statusline rounds to the second, the endpoint does not). */
export const SAME_WINDOW_S = 120
/** The one feed that is this package's own server read at its timestamp: only it may lower a weekly figure inside its window. */
const ENDPOINT_SOURCE = 'oauth'
/** Points two readings of one weekly window may differ before the read model says they disagree. */
export const DISAGREE_POINTS = 5
/** The endpoint rounds a weekly percent up and the statusline to nearest: a feed this many points under the figure confirms it. */
export const ROUNDING_POINTS = 1
/** Seconds of one 5 h window. */
const SESSION_WINDOW_S = 5 * 3600
/**
 * Weekly points one 5 h point can cost at most. Measured on a Max account: a full 5 h window moved the weekly figure
 * 13 to 14 points (0.14 per point); 0.3 leaves room for the smaller plan.
 */
export const WEEKLY_PER_SESSION = 0.3
/** A held-out reading older than this is no longer shown. */
export const HELD_SHOWN_MS = 3600_000
export const STALE_OK_MS = 6 * 3600_000
/** How long the usage endpoint is left alone after the 1st, 2nd and every further consecutive 429 without a `Retry-After`. */
export const BACKOFF_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000] as const
/** A `Retry-After` beyond this is cut to it. */
export const BACKOFF_MAX_MS = 60 * 60_000
/** a dead login is re-probed (in the background) at most this often */
export const AUTH_RETRY_MS = 30 * 60_000
export const REFRESH_MIN_MS = 5 * 60_000
/** Horizon of the expiring-capacity step (earliest reset first): v1.9 widened it from 24 h after the simulation (scripts/claude-account-sim.test.ts). */
export const EXPIRING_S = 72 * 3600
/** The interactive lane leaves home for an account whose week, at its average pace, would leave more than this percent unused (the lab's pick). */
export const BEHIND_WASTE = 20
/** The 98 % weekly ceiling applies this close to the reset. */
export const CEILING_EXPIRING_S = 24 * 3600
/** Weekly% may run this many points ahead of the elapsed share of the 7-day window before an account counts as over pace. */
export const PACE_MARGIN = 15
/** Session% points the home account may run ahead of the other before a spawn moves to the emptier 5h window. */
export const SESSION_MARGIN = 20
const WEEK_S = 7 * 24 * 3600
/** How much more a sooner reset weighs than a later one when sharing work (1 = pure spare-per-hour, higher = harder front-loading of the expiring account). */
export const URGENCY_EXP = 1.5

/** What a reserve holds: `account` (last resort for every pick but its model's launcher, v1's Fable mode) or `allowance` (the model's unused weekly allowance only). */
export const HOLDS = ['account', 'allowance'] as const
export type Hold = (typeof HOLDS)[number]

/** The four modes of an account (packages/accounts/docs/accounts.md §Modes). */
export const MODE_KINDS = ['normal', 'drain', 'reserve', 'paused'] as const
export type ModeKind = (typeof MODE_KINDS)[number]
/**
 * One account's mode. `for`: the model a reserve holds its allowance for (matched against the endpoint's scoped limit).
 * `until`: an ISO time, `reset` (an override only: until the account's weekly window was observed to reset) or absent.
 */
export interface Mode {
  kind: ModeKind
  for?: string | null
  /** reserve only: what it holds back (reserveHold); absent = the account */
  hold?: Hold | null
  until?: string | null
  why?: string | null
}

export interface Account {
  dir: string | null
  plan: string
  /** Capacity units; optional, defaults from the plan (see accountUnits). */
  units?: { session: number; weekly: number }
  homeLanes: string[]
  /** macOS app (as `open -a` names it) signed in to this account; where `claude-relogin` opens the authorize URL. Absent = system default. */
  loginBrowser?: string
  enabled: boolean
  /** Registry v2: the account's standing mode; a live override replaces it (applyModes). */
  mode?: Mode
}
/** The ssh-reachable peer machine whose quota samples this machine imports and whose health `health` reads. */
export interface HostPeer {
  /** Name in health rows. */
  name: string
  /** ssh arguments naming the peer (host alias, user@host, -p ...); read with BatchMode, 5 s connect. */
  ssh: string[]
  /** The peer's claude-account (default `$HOME/.local/bin/claude-account`), as the peer's shell resolves it. */
  bin?: string
  /** The peer's ssh key runs fixed verbs only (`account-usage`, `account-snapshot`, `account-snapshot-core`) instead of a shell command. */
  fixedVerbs?: boolean
  /** `health` reads the peer through its herdr-core (this machine's, else one ssh hop to the peer's own) before plain ssh. */
  herdrCore?: boolean
}
/** What `health --wake` does on a machine: a local notification command ({message}). */
export interface HostWake {
  notify?: string
}
/** One machine of the host block: the entry whose `match` (a case-insensitive regex over the hostname) fits, else the first without one. */
export interface HostMachine {
  match?: string
  /** This machine's name in audit lines and health rows. */
  name: string
  peer?: HostPeer
  wake?: HostWake
}
/**
 * The registry's optional `host` block: everything the package does beyond one machine with plain logins. No block, no
 * adapter: no peer import, no re-login ask, no setup command. Commands are shell templates; {placeholders} are filled with quoted values.
 */
export interface HostConfig {
  machines?: HostMachine[]
  /** Run detached for a dead or soon-dead login ({id}, {reason}); the human's click lives in the command. */
  reloginAsk?: string
  /** Run detached to reach the human ({message}): every 6 h while a re-login ask is unanswered. */
  push?: string
  /** The repair hint a `health` row shows ({id}, {machine}); absent = the plain login command of this machine's own rows. */
  reloginFix?: string
  /** Run once after `add` wrote the entry and created the directory ({id}, {dir}, {plan}); machine setup (rendered settings, MCP registration). */
  afterAdd?: string
}
export interface Registry {
  /** Absent or 1: the v1 file; 2: v1 plus the per-account `mode`. Any other version is refused at load. */
  version?: number
  /** Optional adapters for the machines this registry serves (HostConfig). */
  host?: HostConfig
  accounts: Record<string, Account>
  /** v1 Fable mode: reads as mode reserve for fable on that account (modeOf). Absent or null = off. */
  fable?: string | null
  /** v1 drain mode: reads as mode drain on these accounts (modeOf). Absent or empty = off. Never the fable account. */
  drain?: string[] | null
  /** The order for short weeks as it stands without an override (`claude-account order`). Absent = on, research, building, you. */
  shortOrder?: Partial<ShortOrder>
  /** The live picking policy, a key of POLICIES (packages/accounts/docs/accounts.md §The policy lab). Absent = DEFAULT_POLICY. */
  policy?: string
}

/**
 * One account's quota sample. Percent 0-100, resets epoch seconds. Each window carries its own timestamp (epoch ms):
 * s/s_reset belong to the 5h window (s_ts), w/w_reset to the weekly one (w_ts), so a carried-over window is never
 * judged fresher than it is.
 */
export interface Sample {
  s: number | null
  w: number | null
  s_reset: number | null
  w_reset: number | null
  s_ts: number | null
  w_ts: number | null
  src: string
  /** The usage endpoint's `limits[]` and `weekly_scoped_shares[]` as it gave them, and when (epoch ms); no other feed carries them. */
  limits?: Record<string, unknown>[]
  scoped_shares?: Record<string, unknown>[]
  limits_ts?: number
  /**
   * The feed of the weekly window when it is not `src`: `limits` when it was read from the endpoint's weekly_all limit (a
   * body without `seven_day`, or a limit set that replaced the stored window), else the feed that gave it before a later
   * one moved the 5h half alone. Absent = the feed in `src`.
   */
  w_src?: string
  /** The last reading of the weekly window in force that was held out, more than `DISAGREE_POINTS` below it. */
  w_held?: HeldReading
}
/** A weekly reading that lost to the figure in force: what it said, of which window (epoch s), from which feed, when (epoch ms). */
export interface HeldReading {
  w: number
  w_reset: number
  ts: number
  src: string
}
/** In-memory view assembled from the per-account files under cacheDir(). */
export interface Cache {
  samples: Record<string, Sample>
  /** Exhausted marks: account id -> epoch seconds until which it is out. */
  exhausted: Record<string, number>
  /** epoch ms each mark was made; absent for a mark of an older version */
  exhausted_at?: Record<string, number>
  /** Accounts whose last refresh found no usable login. */
  auth_failed: Record<string, boolean>
  /** epoch ms of the last auth failure per id (the retry cooldown starts there) */
  auth_failed_at: Record<string, number>
  /** The latest observed weekly reset per id (`<id>.reset.json`); absent when none was seen. */
  resets?: Record<string, ObservedReset>
  /** How the last usage-endpoint call of each id ended (`<id>.endpoint.json`); absent when none was recorded. */
  endpoint?: Record<string, EndpointCall>
  /** The rate-limit backoff of each id (`<id>.backoff.json`); absent when none is recorded. */
  backoff?: Record<string, Backoff>
  /** Accounts whose subscription the usage endpoint refuses with 403 (`<id>.blocked.json`); absent when none is. */
  blocked?: Record<string, Blocked>
  /** the order for short weeks with the forecast it works on; set by the adapter that reads it (read.ts), absent: nothing is held */
  short?: ShortState
}
/** No usage GET before `until` (epoch ms); `step` is the rung of `BACKOFF_MS` this 429 took. */
export interface Backoff {
  until: number
  step: number
}
/** The backoff after one more 429: the endpoint's `Retry-After` when it gave one, else the next rung of the ladder. */
export function nextBackoff(prev: Backoff | undefined, retryAfterS: number | null, nowMs: number): Backoff {
  const step = prev ? Math.min(prev.step + 1, BACKOFF_MS.length - 1) : 0
  const wait = retryAfterS === null ? requiredAt(BACKOFF_MS, step) : Math.min(retryAfterS * 1000, BACKOFF_MAX_MS)
  return { until: nowMs + wait, step }
}
/** A weekly reset seen in the samples: when (epoch ms) and the weekly reset time after it (epoch s, null when unknown). */
export interface ObservedReset {
  at: number
  w_before: number | null
  w_reset_before: number | null
  w_reset_after: number | null
}
/** `stale`: the picked account was chosen on a sample older than FRESH_MS (reason keeps the routing rule). */
export interface PickResult {
  picked: string
  reason: string
  stale: boolean
}

export const emptyCache = (): Cache => ({ samples: {}, exhausted: {}, auth_failed: {}, auth_failed_at: {} })

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export { required, requiredAt } from './required.ts'

export const numOrNull = (v: unknown) => v === null || isNum(v)

/** An account id: letters, digits, `_` and `-` (it names cache files). */
export const ID = /^[A-Za-z0-9_-]+$/

/**
 * Canonical plan tier. Anthropic sells Max (5 h session + weekly limit) and Ultra (weekly limit only). The registry
 * used to name the Max multiples (`max5x`, `max20x`); those keep their meaning, a Max with a session window, and read
 * as `max`. Only an explicit `ultra` drops the session dimension. Anything else passes through lowercased.
 */
export function planTier(plan: string): string {
  const p = plan.trim().toLowerCase()
  return /^max\s*\d+x$/.test(p) ? 'max' : p
}

/** False for a plan without a 5 h session limit (Ultra): its session window is never judged, shown or kept. */
export const hasSessionLimit = (a: Account): boolean => planTier(a.plan) !== 'ultra'

/** Capacity units of an account: the registry's own, else from the plan (ultra 4 / 2, max 1 / 1; legacy maxNx: session N/5, weekly 1 + (N/5 - 1)/3, so max20x is 4 / 2; measured ratios, docs/claude-accounts.md). */
export const accountUnits = (a: Account): { session: number; weekly: number } => {
  if (a.units) return a.units
  // legacy maxNx: the 5h window scales with N/5; the weekly one grows slower (20x measured at 2x a 5x), interpolated linearly between
  const n = /^max\s*(\d+)x$/.exec(a.plan.trim().toLowerCase())?.[1]
  if (n) {
    const k = Math.max(1, Number(n) / 5)
    return { session: k, weekly: 1 + (k - 1) / 3 }
  }
  return planTier(a.plan) === 'ultra' ? { session: 4, weekly: 2 } : { session: 1, weekly: 1 }
}

export const defaultAccountId = (reg: Registry) =>
  Object.entries(reg.accounts).find(([, a]) => a.dir === null)?.[0] ?? DEFAULT_ACCOUNT_ID

export function isSample(v: unknown): v is Sample {
  const x = v as Sample | null
  return (
    !!x &&
    typeof x === 'object' &&
    numOrNull(x.s) &&
    numOrNull(x.w) &&
    numOrNull(x.s_reset) &&
    numOrNull(x.w_reset) &&
    numOrNull(x.s_ts) &&
    numOrNull(x.w_ts) &&
    typeof x.src === 'string' &&
    (x.limits === undefined || isObjectList(x.limits)) &&
    (x.scoped_shares === undefined || isObjectList(x.scoped_shares)) &&
    (x.limits_ts === undefined || isNum(x.limits_ts)) &&
    (x.w_src === undefined || typeof x.w_src === 'string') &&
    (x.w_held === undefined || isHeldReading(x.w_held))
  )
}

const isHeldReading = (v: unknown): v is HeldReading => {
  const h = v as HeldReading | null
  return !!h && isNum(h.w) && isNum(h.w_reset) && isNum(h.ts) && typeof h.src === 'string'
}

const isObjectList = (v: unknown): v is Record<string, unknown>[] =>
  Array.isArray(v) && v.every((e) => !!e && typeof e === 'object' && !Array.isArray(e))

/** The endpoint's limit set of whichever side fetched it later; nothing when neither has one (a v1 sample stays as it was). */
function newerLimits(prev: Sample, inc: Sample): Pick<Sample, 'limits' | 'scoped_shares' | 'limits_ts'> {
  const from = isNum(inc.limits_ts) && !(isNum(prev.limits_ts) && prev.limits_ts > inc.limits_ts) ? inc : prev
  if (!isNum(from.limits_ts)) return {}
  return {
    limits: from.limits ?? [],
    ...(from.scoped_shares ? { scoped_shares: from.scoped_shares } : {}),
    limits_ts: from.limits_ts,
  }
}

const hasS = (x: Sample) => x.s !== null
const hasW = (x: Sample) => x.w !== null

/** The endpoint's `weekly_all` limit as a weekly window, dated by the fetch of its limit set; null without a numeric percent and a readable reset. */
export function weeklyFromLimits(
  x: Pick<Sample, 'limits' | 'limits_ts'>,
): Pick<Sample, 'w' | 'w_reset' | 'w_ts'> | null {
  const l = x.limits?.find((e) => e.kind === 'weekly_all')
  const reset = toEpochS(l?.resets_at)
  if (!l || !isNum(l.percent) || !isNum(x.limits_ts) || reset === null) return null
  return { w: l.percent, w_reset: reset, w_ts: x.limits_ts }
}

/** Two reset times of one window. */
const sameWindow = (a: number | null, b: number | null): boolean =>
  a !== null && b !== null && Math.abs(a - b) <= SAME_WINDOW_S

/** The feed the weekly window in force came from (the limit set is the endpoint's). */
export const weeklySource = (x: Sample): string => (x.w_src === 'limits' ? 'oauth' : (x.w_src ?? x.src))

const endpointWeekly = (x: Sample): boolean => weeklySource(x) === ENDPOINT_SOURCE

/**
 * 5 h points of usage since the endpoint's read at `readMs`, as far as the live 5 h window `s` can account for it: the part of
 * the read's own window that was still free, the windows after it, and what this one shows. Without a live window (idle, or
 * a reading of one that is over) only the time bounds it: a whole window per 5 h.
 */
function sessionSpan(
  lim: Pick<Sample, 'limits'>,
  s: { s: number | null; s_reset: number | null },
  readMs: number,
  feedMs: number,
): number {
  const read = readMs / 1000
  if (s.s === null || s.s_reset === null || s.s_reset * 1000 <= feedMs)
    return 100 * Math.ceil(Math.max(0, feedMs - readMs) / 1000 / SESSION_WINDOW_S)
  const start = s.s_reset - SESSION_WINDOW_S
  const own = lim.limits?.find((e) => e.kind === 'session')
  const ownReset = toEpochS(own?.resets_at)
  const ownPct = isNum(own?.percent) ? own.percent : 0
  if (read >= start - SAME_WINDOW_S) return Math.max(0, s.s - (sameWindow(ownReset, s.s_reset) ? ownPct : 0))
  const left = ownReset !== null && ownReset > read ? 100 - ownPct : 0
  const whole = Math.floor(Math.max(0, start - Math.max(ownReset ?? read, read)) / SESSION_WINDOW_S)
  return left + 100 * whole + s.s
}

/**
 * True when the weekly reading `inc` of a feed (not the endpoint) is not physically possible against the endpoint's last read
 * of the same window: it sits more than DISAGREE_POINTS above it plus what the 5 h usage since that read can have cost
 * (`s` is the 5 h window as merged). A session that has not received a response since before a weekly reset that kept its
 * reset time still feeds the figure of before it, and that figure is above the window's every later read.
 */
function weeklyImpossible(
  lim: Pick<Sample, 'limits' | 'limits_ts'>,
  inc: Sample,
  s: { s: number | null; s_reset: number | null },
): boolean {
  const l = weeklyFromLimits(lim)
  if (!l || l.w === null || l.w_ts === null || inc.w === null || inc.w_ts === null) return false
  if (inc.src === ENDPOINT_SOURCE || inc.w_ts <= l.w_ts || !sameWindow(inc.w_reset, l.w_reset)) return false
  const rise = inc.w - l.w
  return rise > DISAGREE_POINTS && rise > DISAGREE_POINTS + WEEKLY_PER_SESSION * sessionSpan(lim, s, l.w_ts, inc.w_ts)
}

/** True when merging `inc` into `prev` leaves its weekly reading out for being impossible (see weeklyImpossible); for the feed log. */
export function weeklyRefused(prev: Sample | null, inc: Sample): boolean {
  return !!prev && weeklyImpossible(newerLimits(prev, inc), inc, mergedSession(prev, inc))
}

/**
 * The endpoint is due for a sample whose weekly figure in force is a feed's (statusline or peer) and sits more than
 * DISAGREE_POINTS above the weekly_all of the endpoint's last read in the same window, or has a held-out feed reading
 * newer than that read; the read must be older than REFRESH_MIN_MS. Only the endpoint can lower a weekly figure, so a feed
 * that keeps the sample fresh must not keep the endpoint from being asked.
 */
export function weeklyNeedsEndpoint(x: Sample | undefined, nowMs: number): boolean {
  if (!x || endpointWeekly(x)) return false
  const l = weeklyFromLimits(x)
  if (!l || l.w_ts === null || nowMs - l.w_ts <= REFRESH_MIN_MS) return false
  if (!sameWindow(x.w_reset, l.w_reset)) return false
  const feedAbove = hasW(x) && x.w! - l.w! > DISAGREE_POINTS
  const held = x.w_held !== undefined && x.w_held.ts > l.w_ts && sameWindow(x.w_held.w_reset, l.w_reset)
  return feedAbove || held
}

const heldReading = (x: Sample): HeldReading | undefined =>
  x.w === null || x.w_reset === null || x.w_ts === null
    ? undefined
    : { w: x.w, w_reset: x.w_reset, ts: x.w_ts, src: weeklySource(x) }

/** `x` carrying `held` while it still disagrees: the same window, more than `DISAGREE_POINTS` below the figure in force. */
function withHeld(x: Sample, held: HeldReading | undefined): Sample {
  const { w_held: _, ...rest } = x
  return held && x.w !== null && sameWindow(held.w_reset, x.w_reset) && x.w - held.w > DISAGREE_POINTS
    ? { ...rest, w_held: held }
    : rest
}

/** The usage endpoint may count a refused session late: only an answer this long after a limit mark argues with it (`disproveExhausted`). */
export const DISPROOF_AFTER_MS = 10 * 60_000

/**
 * A standing limit mark is put to the endpoint: only this machine's own answer ends a wrong one, and the peer's fresh samples
 * would otherwise spare the question for as long as they come. Once a refresh interval, from `DISPROOF_AFTER_MS` after the refusal.
 */
export function markNeedsEndpoint(cache: Cache, id: string, nowMs: number): boolean {
  const until = cache.exhausted[id]
  if (!until || until * 1000 <= nowMs) return false
  if (nowMs - (cache.exhausted_at?.[id] ?? 0) < DISPROOF_AFTER_MS) return false
  return nowMs - (cache.endpoint?.[id]?.at ?? 0) > REFRESH_MIN_MS
}

/** The held-out reading the read model names, while it is recent; null when the sources agree. */
export function weeklyDisagreement(
  x: Sample | undefined,
  nowMs: number,
): { percent: number; source: string; age_s: number } | null {
  const h = x?.w_held
  if (!h || nowMs - h.ts >= HELD_SHOWN_MS) return null
  return { percent: h.w, source: h.src, age_s: Math.round((nowMs - h.ts) / 1000) }
}

/**
 * The weekly window an account is judged by: the endpoint's weekly_all limit replaces a stored window it was fetched
 * after (a tie keeps the window), and one of the same window that a feed set lower, whatever its timestamp (usage only
 * rises inside a window, so only the endpoint itself may say lower).
 * Pure, and applied wherever a sample is merged or loaded, so every reader sees the one figure in force.
 */
export function settleWeekly(x: Sample): Sample {
  const l = weeklyFromLimits(x)
  if (!l) return x
  const newer = !hasW(x) || (x.w_ts ?? 0) < (l.w_ts ?? 0)
  const below = hasW(x) && !endpointWeekly(x) && sameWindow(x.w_reset, l.w_reset) && x.w! < l.w!
  if (!newer && !below) return x
  // a figure the endpoint lowered voids what was held against the higher one
  const held = below ? heldReading(x) : hasW(x) && l.w! < x.w! ? undefined : x.w_held
  return withHeld({ ...x, ...l, src: 'oauth', w_src: 'limits' }, held)
}

/** Whether the merge takes the incoming 5 h window: a lower reading of the stored window is a lagging session, never taken. */
function takesSession(prev: Sample, inc: Sample): boolean {
  const lagging = hasS(inc) && hasS(prev) && sameWindow(inc.s_reset, prev.s_reset) && inc.s! < prev.s!
  return hasS(inc) && !lagging && !(hasS(prev) && (prev.s_ts ?? 0) > (inc.s_ts ?? 0))
}

/** The 5 h window the merge of `prev` and `inc` shows. */
const mergedSession = (prev: Sample, inc: Sample): { s: number | null; s_reset: number | null } =>
  takesSession(prev, inc) ? inc : prev

/**
 * Field-wise merge, per window: an incoming window that is absent (null) keeps what we know; a present one wins
 * unless the stored one has a newer timestamp. Exception: a full endpoint answer (`src: "oauth"`) that carries a
 * weekly window but no 5 h one means the account has no session window now (Ultra, or an idle Max), so the stored
 * session value is dropped instead of living on frozen, unless that session reading is newer than the answer (a delayed reply).
 * A 5 h reading of the window already stored that is LOWER than the stored one is never taken, whatever its timestamp: usage
 * only rises inside a window, and a Claude session that has not refreshed its numbers still feeds the statusline with an
 * old figure under a fresh timestamp (me2 read 100 %, then 35 % from such a session, and a pick chose it on the 35).
 * The weekly window follows the same rule for the statusline and the peer, however old the stored figure is and however far
 * below it the reading falls (me2 read 93 % from the endpoint and 29, 35 and 71 % from idle sessions of the same week); a
 * reading of a window that is already over is such a session's too. The endpoint (`oauth`) alone may lower the figure: a
 * reset that kept its reset time shows once the endpoint reads it. A reading held out more than `DISAGREE_POINTS` below
 * is kept as `w_held`, so the read model says the sources disagree. A same-window feed reading at most `ROUNDING_POINTS` below,
 * not older, is rounding (the endpoint rounds up, the statusline to nearest): it confirms the figure and dates it, `w` stays.
 * A feed's weekly reading far above the endpoint's last read of the same window, more than the 5 h usage since that read can
 * have cost, is never taken either (weeklyImpossible): a session holding the figure of before an early weekly reset.
 */
export function mergeSample(prev: Sample | null, inc: Sample): Sample {
  if (!prev) return settleWeekly(inc)
  const takeS = takesSession(prev, inc)
  const olderW = hasW(prev) && (prev.w_ts ?? 0) > (inc.w_ts ?? 0)
  const feedW = hasW(inc) && hasW(prev) && !endpointWeekly(inc)
  // with a reset time missing on either side the two count as one window, unless the stored one is over
  const oneWindow =
    inc.w_reset === null || prev.w_reset === null
      ? !(prev.w_reset !== null && prev.w_reset * 1000 <= (inc.w_ts ?? 0))
      : sameWindow(inc.w_reset, prev.w_reset)
  const lowerW = feedW && oneWindow && inc.w! < prev.w!
  // a window that had ended when it was fed, under a stored later one: a session idle since before the reset
  const closedW =
    feedW &&
    inc.w_reset !== null &&
    prev.w_reset !== null &&
    inc.w_reset < prev.w_reset &&
    inc.w_reset * 1000 <= (inc.w_ts ?? 0)
  const impossibleW = hasW(inc) && weeklyImpossible(newerLimits(prev, inc), inc, mergedSession(prev, inc))
  const confirmsW = lowerW && !closedW && !olderW && inc.w_ts !== null && prev.w! - inc.w! <= ROUNDING_POINTS
  const takeW = hasW(inc) && !lowerW && !closedW && !olderW && !impossibleW
  const dropS = inc.src === 'oauth' && !hasS(inc) && hasW(inc) && (inc.w_ts ?? 0) >= (prev.s_ts ?? 0)
  const src = takeS || takeW ? inc.src : prev.src
  const wSrc = takeW ? inc.w_src : (prev.w_src ?? (hasW(prev) && prev.src !== src ? prev.src : undefined))
  const merged: Sample = {
    s: takeS ? inc.s : dropS ? null : prev.s,
    s_reset: takeS ? inc.s_reset : dropS ? null : prev.s_reset,
    s_ts: takeS ? inc.s_ts : dropS ? null : prev.s_ts,
    w: takeW ? inc.w : prev.w,
    w_reset: takeW ? inc.w_reset : prev.w_reset,
    w_ts: takeW || confirmsW ? inc.w_ts : prev.w_ts,
    src,
    ...newerLimits(prev, inc),
    ...(wSrc ? { w_src: wSrc } : {}),
  }
  // a late reading with an older timestamp is only behind; one that claims to be newer and lower contradicts the figure
  const contradicts = lowerW && !olderW && prev.w! - inc.w! > DISAGREE_POINTS
  const fell = takeW && hasW(prev) && inc.w! < prev.w!
  const held = contradicts
    ? heldReading({ ...inc, w_reset: inc.w_reset ?? prev.w_reset })
    : fell
      ? undefined
      : prev.w_held
  return settleWeekly(withHeld(merged, held))
}

/** A weekly window moved forward by more than this (s) between two samples: it reset. */
export const RESET_JUMP_S = 24 * 3600
/** Or its percent fell by at least this many points (a manual reset can keep the old time for a moment). */
export const RESET_DROP = 50

/** True when `next` shows a weekly reset against `prev` (packages/accounts/docs/accounts.md §Expiry). */
export function observedReset(prev: Sample | null, next: Sample): boolean {
  if (!prev) return false
  const moved = prev.w_reset !== null && next.w_reset !== null && next.w_reset - prev.w_reset > RESET_JUMP_S
  const fell = prev.w !== null && next.w !== null && prev.w - next.w >= RESET_DROP
  return moved || fell
}

/** A reset time within this of the closed window's end is still that window (the endpoint's time jitters by minutes). */
export const RESET_SLACK_S = 3600

/**
 * True when `inc` is the weekly window a recorded reset already closed, read late: its reset time is still the closed
 * window's (or earlier) and its percent sits at least RESET_DROP above what the cache holds now. Such a sample (a delayed
 * endpoint answer, a peer's old row, a session that has not refreshed its numbers) must never replace the post-reset one:
 * it would show the next fresh sample as a second reset (packages/accounts/docs/accounts.md §Expiry).
 * Only a reset whose time moved on closed a window: a fall that kept the reset time (a stale session's low reading, a
 * manual reset the endpoint has not yet moved) closed nothing, so the higher reading that follows may be the true one.
 */
export function staleAfterReset(stored: Sample | null, inc: Sample, seen: ObservedReset | undefined): boolean {
  if (seen?.w_reset_before == null || inc.w === null || inc.w_reset === null) return false
  if (stored?.w == null) return false
  if (seen.w_reset_after != null && seen.w_reset_after <= seen.w_reset_before + RESET_SLACK_S) return false
  return inc.w_reset <= seen.w_reset_before + RESET_SLACK_S && inc.w - stored.w >= RESET_DROP
}

export const noSession = (x: Sample): Sample => ({ ...x, s: null, s_reset: null, s_ts: null })

/** The cache as the picker must see it: a plan without a 5 h window carries no session half, whatever an older file or feed left behind. */
export function withoutSessionWindows(reg: Registry, cache: Cache): Cache {
  const stale = Object.entries(cache.samples).filter(
    ([id, x]) => Object.hasOwn(reg.accounts, id) && !hasSessionLimit(required(reg.accounts, id)) && hasS(x),
  )
  return stale.length
    ? { ...cache, samples: { ...cache.samples, ...Object.fromEntries(stale.map(([id, x]) => [id, noSession(x)])) } }
    : cache
}

/** ISO string or epoch (s or ms) -> epoch seconds. */
export function toEpochS(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v > 1e12 ? v / 1000 : v)
  if (typeof v === 'string' && v) {
    if (/^\d+$/.test(v)) return toEpochS(Number(v))
    const t = Date.parse(v)
    return Number.isNaN(t) ? null : Math.round(t / 1000)
  }
  return null
}

type Window = { utilization?: number; resets_at?: unknown } | null | undefined

/** Parse `cachedUsageUtilization` out of a `.claude.json` blob; a window the payload omits stays null (merge keeps what we know). */
export function sampleFromClaudeJson(json: unknown, src = 'usage'): Sample | null {
  const c = (json as { cachedUsageUtilization?: { fetchedAtMs?: number; utilization?: Record<string, Window> } })
    ?.cachedUsageUtilization
  if (!c || typeof c.fetchedAtMs !== 'number' || !c.utilization) return null
  const pct = (x: Window) => (typeof x?.utilization === 'number' ? x.utilization : null)
  const f = c.utilization.five_hour
  const d = c.utilization.seven_day
  const s = pct(f)
  const w = pct(d)
  if (s === null && w === null) return null
  return {
    s,
    s_reset: s === null ? null : toEpochS(f?.resets_at),
    s_ts: s === null ? null : c.fetchedAtMs,
    w,
    w_reset: w === null ? null : toEpochS(d?.resets_at),
    w_ts: w === null ? null : c.fetchedAtMs,
    src,
  }
}

/** WARN at or below this many ms of refresh-token life left. */
export const LOGIN_WARN_MS = 7 * 86400_000
/** FAIL at or below this many ms left (or when already past). */
export const LOGIN_FAIL_MS = 2 * 86400_000

export type LoginGrade = 'PASS' | 'WARN' | 'FAIL'

/** PASS > 7 d, WARN <= 7 d, FAIL <= 2 d or past; no timestamp (unreadable item) is a WARN, never a FAIL. */
export function gradeLogin(refreshTokenExpiresAt: number | null, nowMs: number): LoginGrade {
  if (refreshTokenExpiresAt === null) return 'WARN'
  const left = refreshTokenExpiresAt - nowMs
  return left <= LOGIN_FAIL_MS ? 'FAIL' : left <= LOGIN_WARN_MS ? 'WARN' : 'PASS'
}

export interface LoginRow {
  id: string
  /** the account owns the default ~/.claude (CLAUDE_CONFIG_DIR unset) */
  default: boolean
  /** what the login's remaining life says */
  grade: LoginGrade
  /**
   * What the graders (verify rows, heartbeat) act on: the grade, except that a non-default account never reaches FAIL
   * (the picker routes around a dead one, as auth/<id> already treats it). The default account keeps its grade.
   */
  severity: LoginGrade
  /** epoch ms of the refresh token's end of life; null when the item could not be read */
  refresh_expires_at: number | null
  access_expires_at: number | null
  /** the Keychain item's raw rateLimitTier, null when absent or unreadable */
  tier: string | null
  /** plan parsed from the tier (`ultra` / `max`), null when undetectable */
  plan_detected: string | null
  days_left: number | null
  expired: boolean
  detail: string
}

export interface ReloginCandidate {
  id: string
  reason: string
}

/**
 * Accounts that need a human: a refresh that ended `auth-failed`, or a login whose known end of life crossed the WARN
 * line (<= 7 d, incl. already expired). An unreadable item (no date) never asks: that proves nothing about the login.
 */
export function reloginCandidates(results: Record<string, RefreshResult>, logins: LoginRow[]): ReloginCandidate[] {
  const out: ReloginCandidate[] = []
  for (const [id, r] of Object.entries(results)) if (r === 'auth-failed') out.push({ id, reason: 'login is dead' })
  for (const l of logins) {
    if (l.grade === 'PASS' || l.refresh_expires_at === null || out.some((c) => c.id === l.id)) continue
    out.push({ id: l.id, reason: l.expired ? 'login expired' : `login ends in ${l.days_left} d` })
  }
  return out
}

/**
 * Refresh of already-claimed accounts. The login verdict is decoupled from samples: the OAuth usage endpoint gives
 * a sample (which also proves the login); without one, `claude auth status` decides. Each result touches only that
 * account's own files. A binary that could not start gives the claim back (it was not an attempt); a timeout or an
 * unparsable answer keeps it and leaves the auth mark alone.
 * Outcome per account: `fresh` (sample fetched this run), `auth-ok` / `auth-failed` (verdict recorded), `stale`
 * (logged in, but the endpoint gave no sample and the stored one is older than STALE_OK_MS: the feed is silently
 * dying, so the keepalive must go red) or `unresolved`.
 */
export type RefreshResult = 'fresh' | 'auth-ok' | 'stale' | 'auth-failed' | 'unresolved' | 'deferred'

/**
 * How the last usage-endpoint call of an account ended: `ok` (a weekly window came back), `auth` (HTTP 401/403, the token is
 * rejected), `no-weekly` (the endpoint answered with no weekly window), `http` (another status, a 429 for one), `unreachable`
 * (no answer), `no-token` (no readable token in the Keychain).
 */
export type EndpointOutcome = 'ok' | 'auth' | 'no-weekly' | 'http' | 'unreachable' | 'no-token'
export interface EndpointCall {
  /** epoch ms of the call */
  at: number
  status: number | null
  outcome: EndpointOutcome
  /** a short, non-secret excerpt of the error body of a non-200 answer (`error.type: error.message`); absent when there is none */
  detail?: string
}
const OUTCOMES: readonly unknown[] = ['ok', 'auth', 'no-weekly', 'http', 'unreachable', 'no-token']
export const isEndpointCall = (v: unknown): v is EndpointCall => {
  const x = v as EndpointCall | null
  return (
    !!x &&
    typeof x === 'object' &&
    isNum(x.at) &&
    numOrNull(x.status) &&
    OUTCOMES.includes(x.outcome) &&
    (x.detail === undefined || typeof x.detail === 'string')
  )
}
/**
 * The usage endpoint refused this machine's token with HTTP 403 while the login stood: the subscription cannot serve requests
 * (a payment problem, a suspended plan). Kept in `<id>.blocked.json` from the first 403 to the next 200 of this machine's
 * endpoint, whatever other call lands between (a 5xx, a 429, no answer proves nothing); a peer or statusline sample never
 * clears it. A 401 is a different case: an expired token, renewed by the refresh.
 */
export interface Blocked {
  /** epoch ms of the first 403 of this closure */
  since: number
  /** the endpoint's excerpt of the refusal, null when its body gave none */
  detail: string | null
}
export const isBlocked = (v: unknown): v is Blocked => {
  const x = v as Blocked | null
  return !!x && typeof x === 'object' && isNum(x.since) && (x.detail === null || typeof x.detail === 'string')
}
export function endpointOutcome(status: number | null, sample: Sample | null): EndpointOutcome {
  if (sample && sample.w !== null) return 'ok'
  if (status === null) return 'unreachable'
  if (status === 401 || status === 403) return 'auth'
  return status === 200 ? 'no-weekly' : 'http'
}

/** Age (ms) of each window the sample actually has; a window without a timestamp counts as infinitely old. */
const windowAges = (x: Sample | undefined, nowMs: number): number[] => {
  if (!x) return []
  const age = (ts: number | null) => (ts === null ? Infinity : nowMs - ts)
  return [...(hasS(x) ? [age(x.s_ts)] : []), ...(hasW(x) ? [age(x.w_ts)] : [])]
}
/** Oldest window (the sample is only as fresh as its stalest window); Infinity when there is none. */
export const sampleAge = (x: Sample | undefined, nowMs: number) =>
  windowAges(x, nowMs).length ? Math.max(...windowAges(x, nowMs)) : Infinity
/** Newest window, for display. */
export const newestAge = (x: Sample | undefined, nowMs: number) =>
  windowAges(x, nowMs).length ? Math.min(...windowAges(x, nowMs)) : Infinity
export type Freshness = 'fresh' | 'aging' | 'stale' | 'none'
/** The one staleness rule every reader of `usage --json` shares; `none`: there is no sample (no finite age). */
export const freshnessOf = (ageS: number | null): Freshness => {
  if (ageS === null || !Number.isFinite(ageS)) return 'none'
  if (ageS * 1000 <= FRESH_MS) return 'fresh'
  return ageS * 1000 <= AGING_MS ? 'aging' : 'stale'
}
/** True when at least one window is young enough to judge by. */
export const usable = (x: Sample | undefined, nowMs: number) => windowAges(x, nowMs).some((a) => a < STALE_OK_MS)

const matchesLane = (pattern: string, lane: string) =>
  pattern === lane || (pattern.endsWith(':*') && lane.startsWith(pattern.slice(0, -1)))

/** Accounts whose home lanes claim `lane`: exact matches win outright, wildcards only count when nobody matches exactly. */
export function homeIds(reg: Registry, lane: string): string[] {
  const ids = Object.keys(reg.accounts)
  const exact = ids.filter((id) => required(reg.accounts, id).homeLanes.includes(lane))
  return exact.length
    ? exact
    : ids.filter((id) => required(reg.accounts, id).homeLanes.some((h) => matchesLane(h, lane)))
}

/** The pick rests on a sample with a window older than FRESH_MS. */
export const isStaleOk = (cache: Cache, id: string, nowMs: number) =>
  usable(cache.samples[id], nowMs) && sampleAge(cache.samples[id], nowMs) >= FRESH_MS

/**
 * The account's mode at `nowMs`: its own `mode` (the registry's, or the live override applyModes put there) unless its
 * ISO `until` has passed, else the v1 keys (`drain` → drain, `fable` → reserve for fable), else normal.
 */
export function modeOf(reg: Registry, id: string, nowMs: number): Mode {
  const a = Object.hasOwn(reg.accounts, id) ? reg.accounts[id] : undefined
  const m = a?.mode
  if (m && !untilPassed(m.until, nowMs)) return m
  if (reg.drain?.includes(id)) return { kind: 'drain' }
  if (reg.fable === id) return { kind: 'reserve', for: 'fable' }
  return { kind: 'normal' }
}

/** An ISO `until` at or before now; `reset` and none never pass here (modes.ts judges `reset`). */
export function untilPassed(until: string | null | undefined, nowMs: number): boolean {
  if (!until || until === 'reset') return false
  const t = Date.parse(until)
  return !Number.isNaN(t) && t <= nowMs
}

/** A reserve's hold; the default, and what the v1 `fable` key means, is the whole account. */
export const reserveHold = (m: Mode): Hold => (m.hold === 'allowance' ? 'allowance' : 'account')

/** True for an enabled account in drain mode. */
export const isDrain = (reg: Registry, id: string, nowMs: number): boolean =>
  (reg.accounts[id]?.enabled ?? false) && modeOf(reg, id, nowMs).kind === 'drain'
/** True for an account in paused mode: sampled and checked, never handed work. */
export const isPaused = (reg: Registry, id: string, nowMs: number): boolean => modeOf(reg, id, nowMs).kind === 'paused'

/** A reserve's scoped sample is fetched again once it is older than this (one usage GET; the 5-min claim still binds). */
export const SCOPED_FRESH_MS = 30 * 60_000
/** In the final hours before the weekly reset a reserve's unused allowance is released to other work (spec choice A). */
export const RESERVE_RELEASE_S = 24 * 3600

/** One model's scoped weekly limit in a sample: its percent and its share of the weekly limit. */
export interface Scoped {
  percent: number | null
  used: number
  allowance: number
  ts: number
}

const scopeModel = (scope: unknown): string[] => {
  const m = (scope as { model?: { display_name?: unknown; id?: unknown } } | null)?.model
  return [m?.display_name, m?.id].filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase())
}

/** The `weekly_scoped` limit for `model` (display name or id, any case) with its share; null when the sample has none. */
export function scopedLimit(x: Sample | undefined, model: string): Scoped | null {
  if (!x?.limits || !isNum(x.limits_ts)) return null
  const want = model.toLowerCase()
  const i = x.limits.findIndex((l) => l.kind === 'weekly_scoped' && scopeModel(l.scope).includes(want))
  if (i < 0) return null
  const share = x.scoped_shares?.find((s) => s.limit_index === i)
  if (!share || !isNum(share.used_percent_of_weekly) || !isNum(share.allowance_percent_of_weekly)) return null
  const p = x.limits.at(i)?.percent
  return {
    percent: isNum(p) ? p : null,
    used: share.used_percent_of_weekly,
    allowance: share.allowance_percent_of_weekly,
    ts: x.limits_ts,
  }
}

/** A reserve account's budget for other work (packages/accounts/docs/accounts.md §Reserve). `known` false: no fresh scoped sample. */
export interface ReserveBudget {
  for: string
  known: boolean
  /** allowance points not used yet (0 once released) */
  unused: number | null
  weekly: number | null
  ceiling: number
  /** takes other work: weekly + unused under the ceiling */
  open: boolean
  released: boolean
}

/** Null for an account that is not a reserve holding its model's allowance (hold: account has no budget: it holds the whole account). */
export function reserveBudget(reg: Registry, cache: Cache, id: string, nowMs: number): ReserveBudget | null {
  const m = modeOf(reg, id, nowMs)
  if (m.kind !== 'reserve' || !m.for || reserveHold(m) !== 'allowance') return null
  const x = cache.samples[id]
  const ceiling = x ? weeklyMax(x, nowMs) : WEEKLY_MAX
  const unknown: ReserveBudget = {
    for: m.for,
    known: false,
    unused: null,
    weekly: null,
    ceiling,
    open: false,
    released: false,
  }
  const sc = scopedLimit(x, m.for)
  if (!x || !sc || nowMs - sc.ts >= STALE_OK_MS) return unknown
  const weekly = hasW(x) && nowMs - (x.w_ts ?? 0) < STALE_OK_MS ? x.w! : weeklyAllPercent(x)
  if (weekly === null) return unknown
  const msLeft = x.w_reset === null ? null : x.w_reset * 1000 - nowMs
  const released = msLeft !== null && msLeft > 0 && msLeft < RESERVE_RELEASE_S * 1000
  const unused = released ? 0 : Math.max(0, sc.allowance - sc.used)
  return { for: m.for, known: true, unused, weekly, ceiling, open: weekly + unused < ceiling, released }
}

const weeklyAllPercent = (x: Sample): number | null => {
  const p = x.limits?.find((l) => l.kind === 'weekly_all')?.percent
  return isNum(p) ? p : null
}

/** A reserve account whose scoped sample is missing or older than SCOPED_FRESH_MS: due for one usage GET. */
export function scopedDue(reg: Registry, cache: Cache, id: string, nowMs: number): boolean {
  if (modeOf(reg, id, nowMs).kind !== 'reserve') return false
  const ts = cache.samples[id]?.limits_ts
  return !isNum(ts) || nowMs - ts > SCOPED_FRESH_MS
}

/** The weekly ceiling (percent) at `nowMs` for a window resetting at `wReset` (epoch s): 95, 98 in the last 24 h, 100 in the last 3 h; 100 for a drain. */
export function weeklyCeiling(wReset: number | null, nowMs: number, drain = false): number {
  if (drain) return WEEKLY_MAX_FINAL
  const msLeft = wReset === null ? null : wReset * 1000 - nowMs
  if (msLeft === null || msLeft <= 0) return WEEKLY_MAX
  return msLeft < FINAL_S * 1000
    ? WEEKLY_MAX_FINAL
    : msLeft < CEILING_EXPIRING_S * 1000
      ? WEEKLY_MAX_EXPIRING
      : WEEKLY_MAX
}

const weeklyMax = (x: Sample, nowMs: number, drain = false): number => weeklyCeiling(x.w_reset, nowMs, drain)

/** The sample's 5 h window ended before `nowMs`: its percent belongs to a window that is over, and the next one starts at 0 with the first message. */
export const sessionRolled = (x: Sample | undefined, nowMs: number): boolean =>
  !!x && hasS(x) && x.s_reset !== null && x.s_reset * 1000 <= nowMs

/**
 * The account's 5 h percent when it can be judged: the plan has a session limit and the window is younger than
 * STALE_OK_MS. Null otherwise: a plan without a session window (Ultra) is never limited by a leftover sample.
 * A window whose reset has passed reads 0, not the number it ended on.
 */
export function sessionPct(reg: Registry, cache: Cache, id: string, nowMs: number): number | null {
  const x = cache.samples[id]
  const a = Object.hasOwn(reg.accounts, id) ? reg.accounts[id] : undefined
  if (!(a && hasSessionLimit(a) && x && hasS(x) && nowMs - (x.s_ts ?? 0) < STALE_OK_MS)) return null
  return sessionRolled(x, nowMs) ? 0 : x.s
}

/** Enabled, logged in, not exhausted, and every window young enough to judge (< 6 h) is below its threshold. Each window is judged by its own timestamp. */
export function eligible(reg: Registry, cache: Cache, id: string, nowMs: number): boolean {
  const a = Object.hasOwn(reg.accounts, id) ? reg.accounts[id] : undefined
  if (!a?.enabled || cache.auth_failed[id] || cache.blocked?.[id] || isPaused(reg, id, nowMs)) return false
  const x = cache.samples[id]
  if (!x || !usable(x, nowMs)) return false
  if ((sessionPct(reg, cache, id, nowMs) ?? 0) >= SESSION_MAX) return false
  if (hasW(x) && nowMs - (x.w_ts ?? 0) < STALE_OK_MS && x.w! >= weeklyMax(x, nowMs, isDrain(reg, id, nowMs)))
    return false
  const until = cache.exhausted[id]
  if (until && until * 1000 > nowMs) return false
  return true
}

// ── the order for short weeks (packages/accounts/docs/accounts.md §The order for short weeks) ──────────────────────

/** What a session is for: a research sweep or lens, a lead building, the owner himself. */
export const PURPOSES = ['research', 'building', 'you'] as const
export type Purpose = (typeof PURPOSES)[number]
export const isPurpose = (v: unknown): v is Purpose => (PURPOSES as readonly unknown[]).includes(v)
/** A pick with no purpose counts as its lane: the interactive lane is him, every other lane builds. */
export const purposeOfLane = (lane: string): Purpose => (lane === 'interactive' ? 'you' : 'building')

/** While the week is short: the pool's used percent at which the first, the second and the last of the order stop. */
export const SHORT_CEILINGS = [80, 90, 100] as const

export interface ShortOrder {
  on: boolean
  /** who stops first, then second, then last: each purpose once */
  order: Purpose[]
}
export const DEFAULT_SHORT_ORDER: ShortOrder = { on: true, order: [...PURPOSES] }
export const isFullOrder = (v: unknown): v is Purpose[] =>
  Array.isArray(v) && v.length === PURPOSES.length && PURPOSES.every((p) => v.includes(p))

/** What the forecast says of the pool now (pool.ts): the gate below reads nothing else. */
export interface PoolState {
  /** percent of all accounts' weekly capacity used */
  usedPercent: number
  /** epoch ms the pool is empty at the usual pace; null: not in the days ahead */
  runsOut: number | null
  /** epoch ms of the next weekly reset of any account */
  nextReset: number | null
}
/** The first time the order stopped something: when, and who it stopped. */
export interface FirstStop {
  at: string
  held: Purpose[]
}
export interface ShortState {
  stopped?: FirstStop | null
  order: ShortOrder
  /** null: no forecast, so nothing is held */
  pool: PoolState | null
}

/** The order works only while the pool is forecast to run out before the next reset. */
export const shortWeek = (s: ShortState): boolean =>
  s.order.on && s.pool?.runsOut != null && s.pool.nextReset !== null && s.pool.runsOut < s.pool.nextReset

export const ceilingOfPurpose = (order: ShortOrder, purpose: Purpose): number =>
  SHORT_CEILINGS[order.order.indexOf(purpose)] ?? SHORT_CEILINGS[2]

/** The ceiling that stops `purpose` now, or null when it runs. */
export function shortHold(s: ShortState | undefined, purpose: Purpose): number | null {
  if (!s || !shortWeek(s)) return null
  const ceiling = ceilingOfPurpose(s.order, purpose)
  return s.pool!.usedPercent >= ceiling ? ceiling : null
}

/** Why an account takes no work now (packages/accounts/docs/accounts.md §status). The codes are `status --json`'s `closed`. */
export const CLOSED_CODES = [
  'disabled',
  'paused',
  'auth',
  'blocked',
  'no-sample',
  'session-max',
  'weekly-ceiling',
  'exhausted',
  'reserve-budget',
  'short-order',
] as const
export type ClosedCode = (typeof CLOSED_CODES)[number]
export interface Closure {
  closed: ClosedCode
  /** epoch ms when it takes work again, as far as the sample says; null = unknown or only by a person (a login, a mode) */
  opens_at: number | null
}

/**
 * The first reason an account is closed to every lane at `nowMs`, null when it is open. Mirrors `eligible` check by check
 * and adds the reserve budget, so `closure === null` is exactly "`rank` lists it" for the account's own state
 * (test/read-model.test.ts holds the two together).
 */
export function closure(reg: Registry, cache0: Cache, id: string, nowMs: number): Closure | null {
  const cache = withoutSessionWindows(reg, cache0)
  const a = Object.hasOwn(reg.accounts, id) ? reg.accounts[id] : undefined
  if (!a?.enabled) return { closed: 'disabled', opens_at: null }
  if (cache.auth_failed[id]) return { closed: 'auth', opens_at: null }
  if (cache.blocked?.[id]) return { closed: 'blocked', opens_at: null }
  if (isPaused(reg, id, nowMs)) {
    const t = modeOf(reg, id, nowMs).until
    const at = t && t !== 'reset' ? Date.parse(t) : Number.NaN
    return { closed: 'paused', opens_at: Number.isNaN(at) ? null : at }
  }
  const x = cache.samples[id]
  if (!x || !usable(x, nowMs)) return { closed: 'no-sample', opens_at: null }
  const sessionPct0 = sessionPct(reg, cache, id, nowMs)
  if ((sessionPct0 ?? 0) >= SESSION_MAX)
    return { closed: 'session-max', opens_at: x.s_reset === null ? null : x.s_reset * 1000 }
  const drain = isDrain(reg, id, nowMs)
  if (hasW(x) && nowMs - (x.w_ts ?? 0) < STALE_OK_MS && x.w! >= weeklyMax(x, nowMs, drain))
    return { closed: 'weekly-ceiling', opens_at: ceilingOpensAt(x, x.w!, nowMs, drain) }
  const until = cache.exhausted[id]
  if (until && until * 1000 > nowMs) return { closed: 'exhausted', opens_at: until * 1000 }
  const b = reserveBudget(reg, cache, id, nowMs)
  if (b?.known && !b.open) return { closed: 'reserve-budget', opens_at: reserveOpensAt(x, b, nowMs) }
  return null
}

/** The next moment the ceiling rises above `w` (98 and 100 come with the last 24 h and 3 h), else the reset itself. */
function ceilingOpensAt(x: Sample, w: number, nowMs: number, drain: boolean): number | null {
  if (x.w_reset === null) return null
  const reset = x.w_reset * 1000
  for (const t of [reset - CEILING_EXPIRING_S * 1000, reset - FINAL_S * 1000]) {
    if (t > nowMs && weeklyCeiling(x.w_reset, t + 1, drain) > w) return t
  }
  return reset > nowMs ? reset : null
}

/** A closed reserve takes work again when its allowance is released (24 h before the reset) if that leaves room, else at the reset. */
function reserveOpensAt(x: Sample, b: ReserveBudget, nowMs: number): number | null {
  if (x.w_reset === null) return null
  const reset = x.w_reset * 1000
  const release = reset - RESERVE_RELEASE_S * 1000
  if (release > nowMs && b.weekly !== null && b.weekly < weeklyCeiling(x.w_reset, release + 1)) return release
  return reset > nowMs ? reset : null
}

/** Percent of x's 7-day window already elapsed (0..100); null without a weekly reset to measure against. */
export function pace(x: Sample | undefined, nowMs: number): number | null {
  if (!x || !hasW(x) || x.w_reset === null) return null
  return 100 * Math.min(1, Math.max(0, 1 - (x.w_reset * 1000 - nowMs) / (WEEK_S * 1000)))
}

/** Eligible and burning weekly capacity faster than the window elapses (by more than PACE_MARGIN). */
export function overPace(reg: Registry, cache: Cache, id: string, nowMs: number): boolean {
  if (!eligible(reg, cache, id, nowMs)) return false
  const x = cache.samples[id]
  const p = pace(x, nowMs)
  return p !== null && !!x && x.w !== null && x.w > p + PACE_MARGIN
}

/**
 * True when part of `id`'s week is about to be lost: it resets within EXPIRING_S and either its unused weekly percent is more
 * than the 5 h windows left until then hold at the session ceiling (a plan with a 5 h window), or the week at its average
 * pace so far ends with more than `waste` percent unused.
 */
export function behind(
  reg: Registry,
  cache: Cache,
  id: string,
  nowMs: number,
  waste: number,
  load: LoadModel = MEASURED,
): boolean {
  const x = cache.samples[id]
  if (!x || !hasW(x) || x.w_reset === null) return false
  const msLeft = x.w_reset * 1000 - nowMs
  if (!(msLeft > 0 && msLeft < EXPIRING_S * 1000)) return false
  const hoursLeft = msLeft / 3600_000
  const unused = 100 - x.w!
  // the average pace since the window opened: at least WEEK_S - EXPIRING_S has passed here, so it is never read off a young week
  const hoursGone = WEEK_S / 3600 - hoursLeft
  if (unused - (x.w! / hoursGone) * hoursLeft > waste) return true
  const a = required(reg.accounts, id)
  const ratio = hasSessionLimit(a) ? sessionRatio(load, planTier(a.plan)) : null
  if (ratio === null) return false
  const { session, weekly } = accountUnits(a)
  return unused > ((SESSION_MAX * ratio * session) / weekly) * (hoursLeft / 5)
}

/** A picking policy (packages/accounts/docs/accounts.md §The policy lab): the rule with or without the interactive lane's behind step. */
export interface PolicyDef {
  about: string
  /** the horizon of the bulk lanes' earliest-reset-first step */
  expiringS: number
  /** the interactive lane serves an account that is behind (`behind`) before home: the unused percent that counts; null: no such step */
  behindWaste: number | null
}
export const POLICIES = {
  'v1.9': {
    about: 'bulk lanes only: earliest weekly reset first among accounts resetting within 72 h (rules v1.9 and v1.10)',
    expiringS: EXPIRING_S,
    behindWaste: null,
  },
  'v1.11': {
    about: 'v1.9, and the interactive lane serves an account about to lose part of its week before its home',
    expiringS: EXPIRING_S,
    behindWaste: BEHIND_WASTE,
  },
} as const satisfies Record<string, PolicyDef>
export type PolicyName = keyof typeof POLICIES
export const POLICY_NAMES = Object.keys(POLICIES) as PolicyName[]
export const DEFAULT_POLICY: PolicyName = 'v1.11'
/** The rule before the behind step: what the lab judges every candidate against. */
export const BASELINE_POLICY: PolicyName = 'v1.9'
export const isPolicyName = (v: unknown): v is PolicyName => typeof v === 'string' && Object.hasOwn(POLICIES, v)
/** The registry's live policy; an unknown name (refused at load) reads as the default. */
export const livePolicy = (reg: Registry): PolicyName => (isPolicyName(reg.policy) ? reg.policy : DEFAULT_POLICY)
/** What the sample log's `rule` names: the rule version, and the policy when it is not the default. */
export const ruleTag = (policy: PolicyName): string =>
  policy === DEFAULT_POLICY ? RULE_VERSION : `${RULE_VERSION}+${policy}`
/** The policy a ledger line's `rule` names; null for a line from before the rule was recorded. A bare older rule ran v1.9. */
export function policyOfRule(rule: string | null): PolicyName | null {
  if (rule === null) return null
  const [version, name] = rule.split('+')
  if (name !== undefined) return isPolicyName(name) ? name : null
  return version === RULE_VERSION ? DEFAULT_POLICY : BASELINE_POLICY
}

/** Everything a policy decides over. `load`: the measured load model, which the behind step reads. */
export interface PolicySnapshot {
  reg: Registry
  cache: Cache
  lane: string
  nowMs: number
  rng?: () => number
  load?: LoadModel
  purpose?: Purpose
}

/** A named policy as a pure function over a snapshot (the registry's own `policy` is ignored). */
export const pickWith = (name: PolicyName, s: PolicySnapshot): PickResult =>
  pick({ ...s.reg, policy: name }, s.cache, s.lane, s.nowMs, s.rng, s.load, s.purpose)

/**
 * Rule v1.5 (docs/claude-accounts.md §The picker) under the registry's live policy. Among several candidates the highest
 * weight wins (ties follow registry order); with `rng` the candidates share the work in proportion to their weights instead.
 */
export function pick(
  reg: Registry,
  cache0: Cache,
  lane: string,
  nowMs: number,
  rng?: () => number,
  load: LoadModel = MEASURED,
  purpose: Purpose = purposeOfLane(lane),
): PickResult {
  const cache = withoutSessionWindows(reg, cache0)
  // a held purpose takes no account; only he still lands on the default one on his own lane, as its fallback always does
  if (shortHold(cache.short, purpose) !== null) {
    const fallback = lane === 'interactive' && purpose === 'you'
    return { picked: fallback ? defaultAccountId(reg) : SPILL, reason: 'short-order', stale: false }
  }
  const r = pickRaw(reg, cache, lane, nowMs, { rng, def: POLICIES[livePolicy(reg)], load })
  return { ...r, stale: r.reason !== 'interactive-fallback' && r.picked !== SPILL && isStaleOk(cache, r.picked, nowMs) }
}

/** Weekly capacity left under the account's own ceiling (scaled by its plan) per hour to its own reset, sharpened by URGENCY_EXP. */
export function accountWeight(reg: Registry, cache: Cache, id: string, nowMs: number): number {
  const x = cache.samples[id]
  const hasWeek = !!x && hasW(x)
  // a reset that already passed means the cached % predates the rollover: judge it as a fresh week
  const rolled = hasWeek && x.w_reset !== null && x.w_reset * 1000 <= nowMs
  // a reserve inside its budget offers only the room its model's unused allowance leaves (0 without a fresh scoped sample)
  const budget = reserveBudget(reg, cache, id, nowMs)
  const held = budget?.known ? budget.unused! : 0
  const spare = (hasWeek && !rolled ? weeklyMax(x, nowMs, isDrain(reg, id, nowMs)) - x.w! : WEEKLY_MAX) - held
  const hoursLeft =
    hasWeek && !rolled && x.w_reset !== null ? Math.max(1, (x.w_reset * 1000 - nowMs) / 3600_000) : WEEK_S / 3600
  return (spare * accountUnits(required(reg.accounts, id)).weekly) / hoursLeft ** URGENCY_EXP
}

export interface Launch {
  picked: string
  /** false: no account is open and `picked` is the default account */
  open: boolean
}

/**
 * The account a model's launcher lands on. Among the enabled accounts in reserve for `model`, the open one (eligible, scoped
 * percent under 100) with the most unused allowance. None open: the first account of the interactive lane's order (`rank`)
 * whose allowance for the model is not known to be used up. Never a closed account, except the default when none is open.
 */
export function launchAccount(reg: Registry, cache0: Cache, model: string, nowMs: number): Launch {
  const cache = withoutSessionWindows(reg, cache0)
  const want = model.toLowerCase()
  const reserved = Object.keys(reg.accounts).filter((id) => {
    const m = modeOf(reg, id, nowMs)
    return required(reg.accounts, id).enabled && m.kind === 'reserve' && m.for?.toLowerCase() === want
  })
  const fresh = (id: string) => {
    const sc = scopedLimit(cache.samples[id], model)
    return sc && nowMs - sc.ts < STALE_OK_MS ? sc : null
  }
  const hasRoom = (id: string) => (fresh(id)?.percent ?? 0) < 100
  const unused = (id: string) => {
    const sc = fresh(id)
    return sc ? Math.max(0, sc.allowance - sc.used) : -1
  }
  const own = reserved
    .filter((id) => eligible(reg, cache, id, nowMs) && hasRoom(id))
    .reduce<string | undefined>((b, id) => (b === undefined || unused(id) > unused(b) ? id : b), undefined)
  if (own !== undefined) return { picked: own, open: true }

  const first = rank({ reg, cache, lane: 'interactive', nowMs }).find((e) => hasRoom(e.account))
  return first ? { picked: first.account, open: true } : { picked: defaultAccountId(reg), open: false }
}

interface RuleCtx {
  rng?: () => number
  def: PolicyDef
  load: LoadModel
}

function pickRaw(reg: Registry, cache: Cache, lane: string, nowMs: number, ctx: RuleCtx): Omit<PickResult, 'stale'> {
  // Reserve mode, hold: account: the last resort for every pick, whatever its budget says (v1's Fable mode). hold: allowance:
  // inside its budget an account takes its normal place; over it, other work is refused; without a fresh scoped sample the
  // budget is unknown and the account is the last resort
  let open = reg
  const lastResort: string[] = []
  for (const id of Object.keys(reg.accounts)) {
    if (!required(reg.accounts, id).enabled) continue
    const m = modeOf(reg, id, nowMs)
    if (m.kind === 'reserve' && m.for && reserveHold(m) === 'account') {
      lastResort.push(id)
      continue
    }
    const b = reserveBudget(reg, cache, id, nowMs)
    if (!b) continue
    if (!b.known) lastResort.push(id)
    else if (!b.open) open = withoutAccount(open, id)
  }
  if (!lastResort.length) return pickRule(open, cache, lane, nowMs, ctx)
  const spared = pickRule(lastResort.reduce(withoutAccount, open), cache, lane, nowMs, ctx)
  if (spared.picked !== SPILL && spared.reason !== 'interactive-fallback') return spared
  const r = pickRule(open, cache, lane, nowMs, ctx)
  return lastResort.includes(r.picked) ? { ...r, reason: `${modeOf(reg, r.picked, nowMs).for}-reserve` } : r
}

function pickRule(reg: Registry, cache: Cache, lane: string, nowMs: number, ctx: RuleCtx): Omit<PickResult, 'stale'> {
  const { rng, def } = ctx
  const ids = Object.keys(reg.accounts)
  const eligibleIds = ids.filter((id) => eligible(reg, cache, id, nowMs))
  const hot = (id: string) => (sessionPct(reg, cache, id, nowMs) ?? 0) >= SESSION_SOFT_MAX
  // an account near the end of its 5h window is the last choice, not an excluded one
  const cool = eligibleIds.filter((id) => !hot(id))
  const ok = cool.length ? cool : eligibleIds
  const bulk = lane !== 'interactive'

  // Weight = weekly capacity left under the account's own ceiling (scaled by its plan) per hour to its own reset,
  // sharpened by URGENCY_EXP: the account whose window closes soonest with room left is the one whose points would
  // otherwise be lost. Everything is read from the registry and the sample, nothing names an account.
  const weight = (id: string) => accountWeight(reg, cache, id, nowMs)
  const choose = (cands: string[]): string | undefined => {
    if (!rng || cands.length < 2)
      return cands.reduce<string | undefined>(
        (best, id) => (best === undefined || weight(id) > weight(best) ? id : best),
        undefined,
      )
    let r = rng() * cands.reduce((sum, id) => sum + weight(id), 0)
    return cands.find((id) => (r -= weight(id)) < 0) ?? cands[cands.length - 1]
  }
  // drain mode: the owner's chosen accounts go first in every lane while their 5h window is cool
  const draining = cool.filter((id) => isDrain(reg, id, nowMs))
  if (draining.length) return { picked: choose(draining)!, reason: 'drain' }

  if (!bulk && def.behindWaste !== null) {
    const [first] = ok
      .filter((id) => behind(reg, cache, id, nowMs, def.behindWaste!, ctx.load))
      .sort((p, q) => (required(cache.samples, p).w_reset ?? 0) - (required(cache.samples, q).w_reset ?? 0))
    if (first !== undefined) return { picked: first, reason: 'behind' }
  }
  if (bulk) {
    const horizonMs = def.expiringS * 1000
    const expiring = ok
      .filter((id) => {
        const x = required(cache.samples, id)
        const msLeft = x.w_reset === null || !hasW(x) ? null : x.w_reset * 1000 - nowMs
        return msLeft !== null && msLeft > 0 && msLeft < horizonMs
      })
      .sort((p, q) => (required(cache.samples, p).w_reset ?? 0) - (required(cache.samples, q).w_reset ?? 0))
    const [soonest] = expiring
    if (soonest !== undefined) return { picked: soonest, reason: 'expiring-capacity' }
  }
  const homes = homeIds(reg, lane)
  const home = choose(ok.filter((id) => homes.includes(id)))
  if (home && overPace(reg, cache, home, nowMs)) {
    const calm = choose(ok.filter((id) => id !== home && !overPace(reg, cache, id, nowMs)))
    if (calm) return { picked: calm, reason: 'pace' }
  }
  if (home) {
    const hs = sessionPct(reg, cache, home, nowMs)
    const movable = ok.filter((id) => {
      const xs = sessionPct(reg, cache, id, nowMs)
      return (
        id !== home &&
        xs !== null &&
        hs !== null &&
        (hs >= SESSION_PRESSURE || !overPace(reg, cache, id, nowMs)) &&
        hs - xs > SESSION_MARGIN
      )
    })
    // a sibling that shares the lane beats an outsider (iu keeps its room for interactive work)
    const siblings = movable.filter((id) => homes.includes(id))
    const emptier = (siblings.length ? siblings : movable).reduce<string | undefined>((best, id) => {
      if (best === undefined) return id
      const d = sessionPct(reg, cache, id, nowMs)! - sessionPct(reg, cache, best, nowMs)!
      return d < 0 || (d === 0 && weight(id) > weight(best)) ? id : best
    }, undefined)
    if (emptier) return { picked: emptier, reason: 'session' }
    return { picked: home, reason: 'home' }
  }
  // spill: an over-pace account only takes it when every candidate is over pace (v1.7), so a lead or a homeless lane
  // cannot front-load a Max week that the 5h and weekly walls then freeze for days
  const calmOk = ok.filter((id) => !overPace(reg, cache, id, nowMs))
  const other = choose(calmOk.length ? calmOk : ok)
  if (other) return { picked: other, reason: 'spill' }
  if (!bulk) return { picked: defaultAccountId(reg), reason: 'interactive-fallback' }
  return { picked: SPILL, reason: 'no-eligible-account' }
}

/** The registry with one account switched off: how the rule is asked for the next-best choice. */
const withoutAccount = (reg: Registry, id: string): Registry => ({
  ...reg,
  accounts: { ...reg.accounts, [id]: { ...required(reg.accounts, id), enabled: false } },
})

export interface RankEntry {
  account: string
  reason: string
  weight?: number
}

/** Every eligible account in the order rule v1.6 would hand them out: `pick` (deterministic) iterated, the winner removed each round. */
export function rank({
  reg,
  cache,
  lane,
  nowMs,
}: {
  reg: Registry
  cache: Cache
  lane: string
  nowMs: number
}): RankEntry[] {
  const out: RankEntry[] = []
  const live = withoutSessionWindows(reg, cache)
  let rest = reg
  for (let i = Object.keys(reg.accounts).length; i > 0; i--) {
    const p = pick(rest, cache, lane, nowMs)
    if (p.picked === SPILL || p.reason === 'interactive-fallback' || p.reason === 'short-order') break
    out.push({ account: p.picked, reason: p.reason, weight: accountWeight(reg, live, p.picked, nowMs) })
    rest = withoutAccount(rest, p.picked)
  }
  return out
}

export interface PickLine {
  ts: string
  lane: string
  picked: string
  reason: string
  stale: boolean
  [account: string]: unknown
}

/** One JSONL line per pick; per-account {s,w} keyed by registry id. */
export function pickLine(reg: Registry, cache: Cache, lane: string, p: PickResult, nowMs: number): PickLine {
  const accounts = Object.fromEntries(
    Object.keys(reg.accounts).map((id) => [id, { s: cache.samples[id]?.s ?? null, w: cache.samples[id]?.w ?? null }]),
  )
  return { ts: new Date(nowMs).toISOString(), lane, picked: p.picked, reason: p.reason, stale: p.stale, ...accounts }
}

const enabledIds = (reg: Registry): string[] =>
  Object.keys(reg.accounts).filter((id) => required(reg.accounts, id).enabled)

/**
 * Enabled accounts the endpoint may be asked about, however fresh their sample (the poller keeps its own cadence). An
 * auth-failed account is re-probed only after AUTH_RETRY_MS (a dead login must not be hammered); a successful refresh or a
 * statusline record clears the mark. An account in a 429 backoff is left out the same way.
 */
export function pollIds(reg: Registry, cache: Cache, nowMs: number): string[] {
  return enabledIds(reg).filter(
    (id) =>
      !(cache.auth_failed[id] && nowMs - (cache.auth_failed_at[id] ?? 0) <= AUTH_RETRY_MS) &&
      !((cache.backoff?.[id]?.until ?? 0) > nowMs),
  )
}

/** Enabled accounts whose sample is missing or has a window older than 10 min, or whose feed holds the weekly figure above the endpoint, or whose limit mark stands (`markNeedsEndpoint`; the budget is checked at claim time). `manualRetry` (`refresh --ids`) bypasses the cooldown and the backoff. */
export function dueIds(reg: Registry, cache0: Cache, nowMs: number, manualRetry = false): string[] {
  const cache = withoutSessionWindows(reg, cache0)
  // a reserve account is also due when its scoped sample (endpoint only) is older than SCOPED_FRESH_MS
  return (manualRetry ? enabledIds(reg) : pollIds(reg, cache, nowMs)).filter(
    (id) =>
      sampleAge(cache.samples[id], nowMs) > FRESH_MS ||
      scopedDue(reg, cache, id, nowMs) ||
      weeklyNeedsEndpoint(cache.samples[id], nowMs) ||
      markNeedsEndpoint(cache, id, nowMs),
  )
}
