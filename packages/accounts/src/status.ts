// `claude-account status` (packages/accounts/docs/accounts.md §status): the one read model of the accounts. Pure over a snapshot of the registry,
// the cache, the modes in force, the history and the clock; the CLI hands the snapshot in and prints the result.
import {
  type Cache,
  type Registry,
  type Sample,
  CLOSED_CODES,
  SESSION_MAX,
  SHORT_CEILINGS,
  type Purpose,
  type ShortOrder,
  type ShortState,
  accountUnits,
  purposeOfLane,
  shortHold,
  type FirstStop,
  shortWeek,
  closure,
  defaultAccountId,
  hasSessionLimit,
  isNum,
  livePolicy,
  planTier,
  rank,
  required,
  ruleTag,
  sessionRolled,
  reserveBudget,
  weeklyCeiling,
  weeklyDisagreement,
  weeklySource,
  withoutSessionWindows,
  isDrain,
  weeklyCeiling as ceilingOf,
} from './policy.ts'
import { type ModeView, modeField } from './modes.ts'
import { type Forecast, type Held, type ResetEntry, type SampleLine, forecastWeekly } from './history.ts'
import type { HealthSnapshot } from './health-cache.ts'
import { type Factors, shippedFactors } from './factors.ts'
import { type Pool, type PoolAccount, type PoolLines, forecastPool, poolLines } from './pool.ts'
import { type OfferStatus, type Offers, offerStatus, shippedOffers } from './offers.ts'

export const STATUS_SCHEMA_VERSION = 1

/** One account's history as `status` reads it: the week still running (replayAccount's `week`) and its ledger. */
export interface AccountHistory {
  week: Held[]
  resets: ResetEntry[]
  /** its sample lines of the last weeks: what the pool's forecast reads */
  lines?: SampleLine[]
}

export interface StatusInput {
  reg: Registry
  cache: Cache
  views: Record<string, ModeView>
  history: Record<string, AccountHistory>
  nowMs: number
  machine: string
  /** the last health rows of both machines (health-cache.ts); absent or null when none were read yet */
  health?: HealthSnapshot | null
  /** the dated usage factors; default: the ones this build ships with (factors.json) */
  factors?: Factors
  /** the provider's offers; default: the ones this build ships with (offers.json) */
  offers?: Offers
}

/** How many past resets each account row lists. */
export const STATUS_RESETS = 8

const iso = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : new Date(ms).toISOString())
const isoS = (s: number | null | undefined) => (s === null || s === undefined ? null : iso(s * 1000))

/** The lanes status answers for: interactive, bulk, every exact home lane, and `other` for a lane no account claims. */
export function statusLanes(reg: Registry): string[] {
  const homes = Object.values(reg.accounts).flatMap((a) => a.homeLanes.filter((l) => !l.endsWith(':*')))
  return [...new Set(['interactive', 'bulk', ...homes, 'other'])]
}

export interface LaneStatus {
  open: boolean
  /** 1-based place in `rank --lane <lane>`, null when closed */
  position: number | null
  /** the rule's reason for the place (`rank`'s), null when closed */
  reason: string | null
  /** why the account takes no work, one of CLOSED_CODES, null when open */
  closed: (typeof CLOSED_CODES)[number] | null
  /** the reason in plain words, null when open */
  why: string | null
  /** when it takes work again, as far as the sample says */
  opens_at: string | null
}

const pct = (n: number | null) => (n === null ? '?' : `${Math.round(n * 10) / 10}`)

/** The plain-words reason of a closure (packages/accounts/docs/accounts.md §status). */
function closedWhy(
  code: (typeof CLOSED_CODES)[number],
  x: Sample | undefined,
  a: {
    ceiling: number
    /** short-order only: the pool's used percent */
    used?: number | null
    model?: string | null
    mode?: string
    blocked?: string | null
    /** the refusal that marked it out, as a short local time; null: the mark names none */
    refusedAt?: string | null
  },
): string {
  switch (code) {
    case 'disabled':
      return 'not set up (enabled: false in the registry)'
    case 'paused':
      return 'paused by its mode: sampled and checked, takes no work'
    case 'auth':
      return 'its login failed the last check on this machine'
    case 'blocked':
      return `its subscription cannot serve requests: the usage endpoint refuses it with HTTP 403${a.blocked ? ` (${a.blocked})` : ''}; it opens when the endpoint answers 200`
    case 'no-sample':
      return 'no quota sample younger than 6 h to judge it by'
    case 'session-max':
      return `its 5 h window is at ${pct(x?.s ?? null)} % (limit ${SESSION_MAX})`
    case 'weekly-ceiling':
      return `weekly at ${pct(x?.w ?? null)} %, at its ceiling of ${a.ceiling} %${a.mode === 'drain' ? ' (drain)' : ''}`
    case 'short-order':
      return `short week: it stops at ${a.ceiling} % of all accounts' weekly capacity, now ${pct(a.used ?? null)} %; it runs again after the reset`
    case 'exhausted':
      return `a limit hit${a.refusedAt ? ` at ${a.refusedAt}` : ''} marked it out until the window resets; the next quota answer ends it if it was wrong`
    case 'reserve-budget':
      return `holding the unused ${a.model ?? 'model'} allowance: weekly plus the allowance is at its ceiling of ${a.ceiling} %`
  }
}

export interface AccountStatus {
  id: string
  plan: string
  units: { session: number; weekly: number }
  enabled: boolean
  auth_ok: boolean
  exhausted_until: string | null
  limits: Record<string, unknown>[]
  mode: ReturnType<typeof modeField> & { expired: boolean }
  reserve: { for: string; known: boolean; unused: number | null; budget_left: number | null; released: boolean } | null
  /** the first reason it takes no work in any lane, null when it is open */
  closed: { closed: (typeof CLOSED_CODES)[number]; why: string; opens_at: string | null } | null
  lanes: Record<string, LaneStatus>
  forecast:
    | (Omit<Forecast, 'full_at' | 'full_at_week'> & { full_at: string | null; full_at_week: string | null })
    | null
  resets: {
    at: string
    weekly: number | null
    scoped: number | null
    modes: string[]
    rule: string | null
    closed_hours: number
    manual: boolean
  }[]
}

export interface Status {
  schema: number
  at: string
  machine: string
  rule: string
  default_account: string
  lanes: string[]
  accounts: AccountStatus[]
  /** the logins' health of this machine and its peer as the last `claude-account health` or keepalive read them; null before the first */
  health: HealthSnapshot | null
  /** the order for short weeks; absent when the snapshot carried none */
  short_order?: ShortStatus
  /** the forecast of the whole pool (§Pool); null: `pool_reason` says why */
  pool: Pool | null
  pool_reason: string | null
  /** the provider's offers that run now (§Offers); absent when the history was not read */
  offers?: OfferStatus[]
}

/**
 * Whether an account counts in the pool: every enabled one that could be given work, with a weekly reading, a login that
 * works, not paused and not refused (403). A reading older than the picker accepts still counts: it is of the same week,
 * and the next refresh replaces it.
 */
export function inPool(reg: Registry, cache: Cache, views: Record<string, ModeView>, id: string): boolean {
  if (!reg.accounts[id]?.enabled || cache.auth_failed[id] || cache.blocked?.[id]) return false
  return isNum(cache.samples[id]?.w) && required(views, id).mode.kind !== 'paused'
}

const poolAccounts = (i: StatusInput, cache: Cache): PoolAccount[] =>
  Object.entries(i.reg.accounts)
    .filter(([id]) => inPool(i.reg, cache, i.views, id))
    .map(([id, a]) => {
      const x = required(cache.samples, id)
      return { id, units: accountUnits(a).weekly, w: x.w, wReset: x.w_reset }
    })

/** Every enabled account over time (§Pool): what `poolOf` forecasts together, kept by account and by the hour. */
export function buildLines(i: StatusInput): PoolLines {
  const cache = withoutSessionWindows(i.reg, i.cache)
  const accounts = poolAccounts(i, cache)
  const pooled = new Set(accounts.map((a) => a.id))
  return poolLines({
    nowMs: i.nowMs,
    accounts,
    others: Object.entries(i.reg.accounts).flatMap(([id, a]) => (a.enabled && !pooled.has(id) ? [id] : [])),
    lines: Object.values(i.history).flatMap((h) => h.lines ?? []),
    factors: i.factors ?? shippedFactors(),
  })
}

function poolOf(i: StatusInput, cache: Cache): { pool: Pool | null; pool_reason: string | null } {
  const accounts = poolAccounts(i, cache)
  if (!Object.values(i.history).some((h) => h.lines)) return { pool: null, pool_reason: 'the history was not read' }
  const lines = Object.values(i.history).flatMap((h) => h.lines ?? [])
  const r = forecastPool({ nowMs: i.nowMs, accounts, lines, factors: i.factors ?? shippedFactors() })
  return { pool: r.pool, pool_reason: r.reason }
}

/** A use is read from the ledger, so a status without the history names no offers rather than calling every one unused. */
function offersOf(i: StatusInput): { offers?: OfferStatus[] } {
  if (!Object.keys(i.history).length) return {}
  const resets = Object.fromEntries(Object.entries(i.history).map(([id, h]) => [id, h.resets]))
  return { offers: offerStatus((i.offers ?? shippedOffers()).list, resets, i.nowMs) }
}

const limitsOf = (x: Sample | undefined, hasSession: boolean, nowMs: number): Record<string, unknown>[] => {
  if (!x) return []
  const age = (ts: number | null | undefined) => (isNum(ts) ? Math.round((nowMs - ts) / 1000) : null)
  const out: Record<string, unknown>[] = []
  if (hasSession && x.s !== null)
    out.push({
      kind: 'session',
      percent: sessionRolled(x, nowMs) ? 0 : x.s,
      resets_at: isoS(x.s_reset),
      age_s: age(x.s_ts),
      source: x.src,
    })
  const disagrees = weeklyDisagreement(x, nowMs)
  if (x.w !== null)
    out.push({
      kind: 'weekly_all',
      percent: x.w,
      resets_at: isoS(x.w_reset),
      age_s: age(x.w_ts),
      source: weeklySource(x),
      ...(disagrees ? { disagrees } : {}),
    })
  // the scoped limits come from the endpoint only: the sample keeps them as it was given, with the age of that fetch
  ;(x.limits ?? []).forEach((l, i) => {
    if (l.kind !== 'weekly_scoped') return
    const m = (l.scope as { model?: { display_name?: unknown; id?: unknown } } | null)?.model
    const name = typeof m?.display_name === 'string' ? m.display_name : typeof m?.id === 'string' ? m.id : null
    const share = x.scoped_shares?.find((s) => s.limit_index === i)
    out.push({
      kind: 'weekly_scoped',
      model: name,
      percent: isNum(l.percent) ? l.percent : null,
      resets_at: typeof l.resets_at === 'string' ? l.resets_at : isoS(x.w_reset),
      age_s: age(x.limits_ts),
      source: 'oauth',
      allowance_percent_of_weekly: isNum(share?.allowance_percent_of_weekly) ? share.allowance_percent_of_weekly : null,
      used_percent_of_weekly: isNum(share?.used_percent_of_weekly) ? share.used_percent_of_weekly : null,
    })
  })
  return out
}

/** The order for short weeks and what it holds now. */
export interface ShortStatus extends ShortOrder {
  /** the percent at which each place of the order stops while the week is short */
  ceilings: number[]
  /** on, and the pool is forecast to run out before the next reset */
  active: boolean
  used_percent: number | null
  runs_out: string | null
  ends_at: string | null
  /** the purposes stopped now */
  held: Purpose[]
  /** the first time it ever stopped something on this machine */
  first_stop: FirstStop | null
}

export function shortStatus(s: ShortState): ShortStatus {
  const active = shortWeek(s)
  return {
    on: s.order.on,
    order: s.order.order,
    ceilings: [...SHORT_CEILINGS],
    active,
    used_percent: s.pool?.usedPercent ?? null,
    runs_out: iso(s.pool?.runsOut),
    ends_at: active ? iso(s.pool!.nextReset) : null,
    held: s.order.order.filter((p) => shortHold(s, p) !== null),
    first_stop: s.stopped ?? null,
  }
}

/** Every account with its limits, its mode, whether it takes work per lane and why not, its forecast and its last resets. */
export function buildStatus(i: StatusInput): Status {
  const { reg, nowMs } = i
  const cache = withoutSessionWindows(reg, i.cache)
  const lanes = statusLanes(reg)
  const order = Object.fromEntries(lanes.map((lane) => [lane, rank({ reg, cache, lane, nowMs })]))
  const accounts = Object.entries(reg.accounts).map(([id, a]): AccountStatus => {
    const x = cache.samples[id]
    const view = required(i.views, id)
    const hist = i.history[id] ?? { week: [], resets: [] }
    const units = accountUnits(a)
    const drain = isDrain(reg, id, nowMs)
    const b = reserveBudget(reg, cache, id, nowMs)
    const cl = closure(reg, cache, id, nowMs)
    const ctx = {
      ceiling: weeklyCeiling(x?.w_reset ?? null, nowMs, drain),
      model: view.mode.for ?? null,
      mode: view.mode.kind,
      blocked: cache.blocked?.[id]?.detail ?? null,
      refusedAt: cache.exhausted_at?.[id] ? shortTime(iso(cache.exhausted_at[id]), nowMs) : null,
    }
    const why = (code: (typeof CLOSED_CODES)[number]) => closedWhy(code, x, ctx)
    const until = cache.exhausted[id]
    const laneStatus = Object.fromEntries(
      lanes.map((lane): [string, LaneStatus] => {
        const rows = required(order, lane)
        const at = rows.findIndex((e) => e.account === id)
        const hit = rows[at]
        if (hit)
          return [lane, { open: true, position: at + 1, reason: hit.reason, closed: null, why: null, opens_at: null }]
        // closure() is null exactly for the accounts rank lists; the guard keeps a disagreement visible instead of silent
        const purpose = purposeOfLane(lane)
        const hold = shortHold(cache.short, purpose)
        const c =
          cl ??
          (hold === null
            ? { closed: 'no-sample' as const, opens_at: null }
            : { closed: 'short-order' as const, opens_at: cache.short!.pool!.nextReset })
        return [
          lane,
          {
            open: false,
            position: null,
            reason: null,
            closed: c.closed,
            why:
              c.closed === 'short-order'
                ? closedWhy(c.closed, x, { ...ctx, ceiling: hold!, used: cache.short!.pool!.usedPercent })
                : why(c.closed),
            opens_at: iso(c.opens_at),
          },
        ]
      }),
    )
    const series: Pick<Held, 'ts' | 'w'>[] = hist.week
    const f =
      x && x.w !== null ? forecastWeekly({ nowMs, w: x.w, wReset: x.w_reset, weeklyUnits: units.weekly, series }) : null
    const forecast = f && { ...f, full_at: iso(f.full_at), full_at_week: iso(f.full_at_week) }
    return {
      id,
      plan: planTier(a.plan),
      units,
      enabled: a.enabled,
      auth_ok: !cache.auth_failed[id],
      exhausted_until: until && until * 1000 > nowMs ? iso(until * 1000) : null,
      limits: limitsOf(x, hasSessionLimit(a), nowMs),
      mode: { ...modeField(view), expired: view.expired },
      reserve: b && {
        for: b.for,
        known: b.known,
        unused: b.unused,
        budget_left: b.known ? Math.round((b.ceiling - b.weekly! - b.unused!) * 10) / 10 : null,
        released: b.released,
      },
      closed: cl && { closed: cl.closed, why: why(cl.closed), opens_at: iso(cl.opens_at) },
      lanes: laneStatus,
      forecast,
      resets: hist.resets
        .slice(-STATUS_RESETS)
        .reverse()
        .map((r) => ({
          at: iso(r.at)!,
          weekly: r.weekly,
          scoped: r.scoped,
          modes: r.modes,
          rule: r.rule,
          closed_hours: r.closed_hours,
          manual: r.manual,
        })),
    }
  })
  return {
    schema: STATUS_SCHEMA_VERSION,
    at: iso(nowMs)!,
    machine: i.machine,
    rule: ruleTag(livePolicy(reg)),
    default_account: defaultAccountId(reg),
    lanes,
    accounts,
    health: i.health ?? null,
    ...(cache.short ? { short_order: shortStatus(cache.short) } : {}),
    ...poolOf(i, cache),
    ...offersOf(i),
  }
}

/** A window this close to its ceiling (points) is the one a limit hit most likely came from. */
export const WALL_NEAR_POINTS = 10

/**
 * Where a lead that ran into a wall should wait: the reset (epoch ms) of the window nearest its ceiling, when that window is
 * within `WALL_NEAR_POINTS` of it and the reset is ahead (a 5 h window wins a tie: it opens sooner); null otherwise. A rate
 * limit at 10 % use is a throttle, not a window. Read from the status row, so the ceilings are the rule's own.
 */
export function wallResetAt(
  a: { limits: AccountStatus['limits']; mode: { kind: string } },
  nowMs: number,
): number | null {
  const find = (kind: string) => a.limits.find((l) => l.kind === kind)
  const session = find('session')
  const weekly = find('weekly_all')
  const resetOf = (l: Record<string, unknown> | undefined): number | null => {
    const t = typeof l?.resets_at === 'string' ? Date.parse(l.resets_at) : Number.NaN
    return Number.isNaN(t) ? null : t
  }
  const percentOf = (l: Record<string, unknown> | undefined): number | null => (isNum(l?.percent) ? l.percent : null)
  const sessionPct = percentOf(session)
  const weeklyPct = percentOf(weekly)
  const weeklyReset = resetOf(weekly)
  const sessionLeft = sessionPct === null ? null : SESSION_MAX - sessionPct
  const weeklyLeft =
    weeklyPct === null
      ? null
      : ceilingOf(weeklyReset === null ? null : weeklyReset / 1000, nowMs, a.mode.kind === 'drain') - weeklyPct
  const left = Math.min(sessionLeft ?? Number.POSITIVE_INFINITY, weeklyLeft ?? Number.POSITIVE_INFINITY)
  if (left > WALL_NEAR_POINTS) return null
  const useWeekly = weeklyLeft !== null && (sessionLeft === null || weeklyLeft < sessionLeft)
  const at = useWeekly ? weeklyReset : resetOf(session)
  return at !== null && at > nowMs ? at : null
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** "Fri 14:00" in the machine's local time; the date follows when it is more than six days away. */
export function shortTime(isoTime: string | null, nowMs: number): string {
  if (!isoTime) return '-'
  const d = new Date(isoTime)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const far = Math.abs(d.getTime() - nowMs) > 6 * 86400_000
  return far ? `${d.getMonth() + 1}/${d.getDate()} ${hm}` : `${DAYS[d.getDay()]} ${hm}`
}

/**
 * One line per account, led by the forecast: `me2 drain until reset · weekly 92 % · full Fri 14:00 · resets Sat 18:00`.
 * A closed account says why and when it opens; a forecast that does not fill the week says what it ends at.
 */
export function statusLine(a: AccountStatus, nowMs: number): string {
  const w = a.limits.find((l) => l.kind === 'weekly_all')
  const m = a.mode
  const kind = m.kind === 'reserve' ? `reserve for ${m.for}` : m.kind
  const modeText =
    m.kind === 'normal'
      ? 'normal'
      : `${kind}${m.until ? ` until ${m.until === 'reset' ? 'reset' : shortTime(m.until_at, nowMs)}` : ''}`
  const f = a.forecast
  const parts = [`${a.id} ${modeText}`]
  if (!a.enabled) parts.push('disabled')
  const other = w?.disagrees as { percent: number; source: string } | undefined
  const note = other ? ` (${other.source} also reads ${pct(other.percent)} %)` : ''
  parts.push(w ? `weekly ${pct(w.percent as number)} %${note}` : 'no weekly sample')
  if (f)
    parts.push(
      f.full_at !== null
        ? `full ${shortTime(f.full_at, nowMs)}`
        : `ends at ${pct(f.weekly_at_reset)} % (${f.waste_units} units unused)`,
    )
  if (w?.resets_at) parts.push(`resets ${shortTime(w.resets_at as string, nowMs)}`)
  if (a.closed)
    parts.push(`closed: ${a.closed.why}${a.closed.opens_at ? `, opens ${shortTime(a.closed.opens_at, nowMs)}` : ''}`)
  return parts.join(' · ')
}

/** The ledger rows of one account as text: `Sat 18:00  weekly 99 %  scoped 12 %  drain  closed 3.5 h`. */
export function resetLine(id: string, r: AccountStatus['resets'][number], nowMs: number): string {
  return [
    id.padEnd(6),
    `reset ${shortTime(r.at, nowMs)}${r.manual ? ' (manual)' : ''}`,
    `weekly ${r.weekly === null ? '-' : pct(r.weekly)} %`,
    `scoped ${r.scoped === null ? '-' : pct(r.scoped)} %`,
    r.modes.join('+') || 'normal',
    `closed ${r.closed_hours} h`,
  ].join('  ')
}

// ── The schema `status --json` validates against (JSON Schema, the subset test/schema.ts understands) ───────────────────────

const nullable = (t: string | string[]) => ({ type: [...(Array.isArray(t) ? t : [t]), 'null'] })
const num = { type: 'number' }
const str = { type: 'string' }
const NUM_OR_NULL = nullable('number')
const STR_OR_NULL = nullable('string')

export const STATUS_SCHEMA = {
  type: 'object',
  required: ['schema', 'at', 'machine', 'rule', 'default_account', 'lanes', 'accounts', 'health'],
  properties: {
    schema: { type: 'number', enum: [STATUS_SCHEMA_VERSION] },
    at: str,
    machine: str,
    rule: str,
    default_account: str,
    lanes: { type: 'array', items: str },
    pool: {
      ...nullable('object'),
      required: [
        'method',
        'units',
        'accounts',
        'basis_days',
        'per_day',
        'week_percent',
        'left_now',
        'past',
        'changes',
        'each',
        'days',
        'expiring',
        'runs_out',
        'warning',
      ],
      properties: {
        method: str,
        units: num,
        accounts: num,
        basis_days: num,
        per_day: {
          type: 'object',
          required: ['quiet', 'usual', 'busy'],
          properties: { quiet: num, usual: num, busy: num },
        },
        week_percent: num,
        left_now: num,
        past: {
          type: 'array',
          items: { type: 'object', required: ['at', 'left'], properties: { at: str, left: num } },
        },
        changes: {
          type: 'array',
          items: { type: 'object', required: ['at', 'factor'], properties: { at: str, factor: num } },
        },
        each: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'units', 'used', 'reset', 'unused', 'full_at'],
            properties: { id: str, units: num, used: num, reset: STR_OR_NULL, unused: num, full_at: STR_OR_NULL },
          },
        },
        days: {
          type: 'array',
          items: {
            type: 'object',
            required: ['at', 'factor', 'left'],
            properties: {
              at: str,
              factor: num,
              left: {
                type: 'object',
                required: ['low', 'usual', 'high'],
                properties: { low: num, usual: num, high: num },
              },
            },
          },
        },
        expiring: {
          type: 'array',
          items: {
            type: 'object',
            required: ['at', 'low', 'usual', 'high'],
            properties: { at: str, low: num, usual: num, high: num },
          },
        },
        runs_out: {
          type: 'object',
          required: ['usual', 'busy'],
          properties: { usual: STR_OR_NULL, busy: STR_OR_NULL },
        },
        warning: STR_OR_NULL,
      },
    },
    pool_reason: STR_OR_NULL,
    short_order: {
      type: 'object',
      required: ['on', 'order', 'ceilings', 'active', 'used_percent', 'runs_out', 'ends_at', 'held'],
      properties: {
        on: { type: 'boolean' },
        order: { type: 'array', items: str },
        ceilings: { type: 'array', items: num },
        active: { type: 'boolean' },
        used_percent: NUM_OR_NULL,
        runs_out: STR_OR_NULL,
        ends_at: STR_OR_NULL,
        held: { type: 'array', items: str },
        // null until the first stop; the schema subset has no nullable object
        first_stop: {},
      },
    },
    offers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'from', 'to', 'accounts', 'model', 'note', 'source', 'used', 'maybe_used'],
        properties: {
          id: str,
          kind: { type: 'string', enum: ['reset', 'price'] },
          from: str,
          to: str,
          // a count or 'all'
          accounts: {},
          model: STR_OR_NULL,
          note: str,
          words: STR_OR_NULL,
          source: str,
          used: { type: 'array', items: str },
          maybe_used: { type: 'array', items: str },
        },
      },
    },
    health: {
      ...nullable('object'),
      required: ['at', 'rows'],
      properties: {
        at: str,
        rows: {
          type: 'array',
          items: {
            type: 'object',
            required: ['machine', 'id', 'check', 'state', 'detail', 'fix'],
            properties: {
              machine: str,
              id: str,
              check: { type: 'string', enum: ['reach', 'login', 'quota'] },
              state: { type: 'string', enum: ['ok', 'warn', 'fail'] },
              detail: str,
              fix: STR_OR_NULL,
              via: { type: 'string', enum: ['core', 'ssh'] },
              ends_at: str,
              days_left: num,
              since: str,
            },
          },
        },
      },
    },
    accounts: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'id',
          'plan',
          'units',
          'enabled',
          'auth_ok',
          'exhausted_until',
          'limits',
          'mode',
          'reserve',
          'closed',
          'lanes',
          'forecast',
          'resets',
        ],
        properties: {
          id: str,
          plan: str,
          units: { type: 'object', required: ['session', 'weekly'], properties: { session: num, weekly: num } },
          enabled: { type: 'boolean' },
          auth_ok: { type: 'boolean' },
          exhausted_until: STR_OR_NULL,
          limits: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind', 'percent', 'resets_at', 'age_s', 'source'],
              properties: {
                kind: { type: 'string', enum: ['session', 'weekly_all', 'weekly_scoped'] },
                model: STR_OR_NULL,
                percent: NUM_OR_NULL,
                resets_at: STR_OR_NULL,
                age_s: NUM_OR_NULL,
                source: str,
                allowance_percent_of_weekly: NUM_OR_NULL,
                used_percent_of_weekly: NUM_OR_NULL,
              },
            },
          },
          mode: {
            type: 'object',
            required: ['kind', 'for', 'until', 'until_at', 'why', 'source', 'set_at', 'set_on', 'expired'],
            properties: {
              kind: { type: 'string', enum: ['normal', 'drain', 'reserve', 'paused'] },
              for: STR_OR_NULL,
              until: STR_OR_NULL,
              until_at: STR_OR_NULL,
              why: STR_OR_NULL,
              source: { type: 'string', enum: ['override', 'registry'] },
              set_at: STR_OR_NULL,
              set_on: STR_OR_NULL,
              expired: { type: 'boolean' },
            },
          },
          reserve: {
            ...nullable('object'),
            required: ['for', 'known', 'unused', 'budget_left', 'released'],
            properties: {
              for: str,
              known: { type: 'boolean' },
              unused: NUM_OR_NULL,
              budget_left: NUM_OR_NULL,
              released: { type: 'boolean' },
            },
          },
          closed: {
            ...nullable('object'),
            required: ['closed', 'why', 'opens_at'],
            properties: { closed: { type: 'string', enum: [...CLOSED_CODES] }, why: str, opens_at: STR_OR_NULL },
          },
          lanes: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              required: ['open', 'position', 'reason', 'closed', 'why', 'opens_at'],
              properties: {
                open: { type: 'boolean' },
                position: NUM_OR_NULL,
                reason: STR_OR_NULL,
                closed: { type: ['string', 'null'], enum: [...CLOSED_CODES, null] },
                why: STR_OR_NULL,
                opens_at: STR_OR_NULL,
              },
            },
          },
          forecast: {
            ...nullable('object'),
            required: [
              'method',
              'weekly_at_reset',
              'full_at',
              'full_at_week',
              'waste_percent',
              'waste_units',
              'burn_per_hour',
              'basis_hours',
            ],
            properties: {
              method: str,
              weekly_at_reset: num,
              full_at: STR_OR_NULL,
              full_at_week: STR_OR_NULL,
              waste_percent: num,
              waste_units: num,
              burn_per_hour: num,
              basis_hours: num,
            },
          },
          resets: {
            type: 'array',
            items: {
              type: 'object',
              required: ['at', 'weekly', 'scoped', 'modes', 'rule', 'closed_hours', 'manual'],
              properties: {
                at: str,
                weekly: NUM_OR_NULL,
                scoped: NUM_OR_NULL,
                modes: { type: 'array', items: str },
                rule: STR_OR_NULL,
                closed_hours: num,
                manual: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
  },
} as const
