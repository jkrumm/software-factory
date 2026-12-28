import { whenWords } from '@software-factory/contract'
import { type Freshness, freshnessOf } from '@software-factory/accounts/policy'

/**
 * Whether an account takes new leads, why not, when it opens again and in what order is decided in one place:
 * `packages/accounts` (the picker's rule, `claude-account status`). The server does not keep limits or a weekly pace of its
 * own for accounts: each poll copies the package's verdict for the lane the factory uses (`RANK_LANE`) onto the reading.
 * What only the server knows stays here: one new lead per quota sample on an account whose 5-hour window is hot
 * (`pacedBySample`), and that a stale sample admits nothing (`isFresh`). No count of leads closes an account: its window
 * does, and how many leads run at once is the host's lead aim.
 */

/** A 5-hour window above this share of its use paces an account: one new lead per quota sample. Below it, and with no 5-hour window, a lead takes the account at once. */
const SAMPLE_PACE_ABOVE = 70

/** The poll runs at most this often; a pass reads again when the newest reading is older. */
export const POLL_EVERY_MS = 60_000

/** The lane whose order of accounts the factory takes from the package: the bulk lane, where leads run. */
export const RANK_LANE = 'bulk'

/** One account as one poll saw it. Percentages are of the window; null is "no sample". */
export interface AccountReading {
  account: string
  /** when the poll took it */
  readAt: Date
  /** when the picker sampled the account (the poll's time minus the sample's age) */
  sampledAt: Date | null
  enabled: boolean
  authOk: boolean
  fiveHourUsed: number | null
  weeklyUsed: number | null
  fiveHourResetsAt: Date | null
  weeklyResetsAt: Date | null
  exhaustedUntil: Date | null
  /** the package's verdict for `RANK_LANE`: the account takes work */
  open: boolean
  /** 1-based place in the lane's order, null when closed */
  position: number | null
  /** the rule's reason for the place, null when closed */
  reason: string | null
  /** why it takes no work, in words; null when open */
  closedWhy: string | null
  /** when it takes work again, as far as the sample says; null when open or unknown */
  opensAt: Date | null
  /** the reset of the window nearest its ceiling when it is within a few points of it: what a lead that hit a wall waits for */
  wallResetAt: Date | null
}

/**
 * Whether an account takes at most one new lead per quota sample: only one with a 5-hour window, and only once that
 * window is above `SAMPLE_PACE_ABOVE`. An account with only a weekly limit has no window to overshoot in minutes.
 */
const pacedBySample = (reading: AccountReading): boolean =>
  reading.fiveHourUsed !== null && reading.fiveHourUsed > SAMPLE_PACE_ABOVE

/**
 * Whether the account's own limit is reached by its reading: a rate limit it hit (`exhaustedUntil`) or a window at 100 %.
 * The package closes an account earlier than that (the weekly ceiling, the 5-hour maximum) and Claude Code still takes
 * prompts there; a spent account refuses them, so no lead starts, wakes or resumes on it whatever the verdict says.
 */
export function isSpent(reading: AccountReading, now: Date): boolean {
  const hit = reading.exhaustedUntil !== null && reading.exhaustedUntil > now
  return hit || (reading.fiveHourUsed ?? 0) >= 100 || (reading.weeklyUsed ?? 0) >= 100
}

/** The earliest reset ahead that ends what spends the account: the reading's own opening, a rate limit, a full window. Null: none known. */
export function spentOpensAt(reading: AccountReading, now: Date): Date | null {
  const weekly = (reading.weeklyUsed ?? 0) >= 100 ? reading.weeklyResetsAt : null
  const session = (reading.fiveHourUsed ?? 0) >= 100 ? reading.fiveHourResetsAt : null
  const times = [reading.opensAt, reading.exhaustedUntil, weekly, session]
    .filter((t): t is Date => t !== null && t > now)
    .sort((a, b) => a.getTime() - b.getTime())
  return times[0] ?? null
}

/** Why the package's open verdict does not hold for a spent account, in words. */
const spentWhy = (reading: AccountReading, now: Date): string => {
  if (reading.exhaustedUntil !== null && reading.exhaustedUntil > now) return 'hit its rate limit'
  return (reading.weeklyUsed ?? 0) >= 100 ? 'weekly at 100 %' : '5 h window at 100 %'
}

/** A window at least this used, when a session hit its limit, is the one it ran into; below it the limit is a throttle, not a window. */
const WALL_EVIDENCE_PERCENT = 50

/**
 * Until when an account is spent after a session hit its limit on it: the reset of the window nearest its ceiling when the
 * reading has one (`wallResetAt`), else the earliest reset among the windows that are at least `WALL_EVIDENCE_PERCENT` used (when
 * the wall could be either, the shorter mark is the cheaper mistake: a lead refused again marks the next window).
 * The wall is the evidence, not the sample: a reading that shows the account at 59 % (a lagging session's figure) does not
 * argue with a lead that was refused. Null: no window to blame, or none resets ahead (a throttle is no window).
 */
export function hitUntil(reading: AccountReading, now: Date): Date | null {
  if (reading.wallResetAt && reading.wallResetAt > now) return reading.wallResetAt
  const windows = [
    { used: reading.fiveHourUsed, reset: reading.fiveHourResetsAt },
    { used: reading.weeklyUsed, reset: reading.weeklyResetsAt },
  ]
  const resets = windows.flatMap((w) =>
    (w.used ?? 0) >= WALL_EVIDENCE_PERCENT && w.reset !== null && w.reset > now ? [w.reset] : [],
  )
  return resets.toSorted((a, b) => a.getTime() - b.getTime())[0] ?? null
}

/** What a reading is judged by (`Pick` is this module's own type below). */
type Sampled = { readonly sampledAt: Date | null }

/** How old the account's sample is, by the package's one staleness rule; `none`: it was never sampled. */
export const readingFreshness = ({ sampledAt }: Sampled, now: Date): Freshness =>
  freshnessOf(sampledAt === null ? null : (now.getTime() - sampledAt.getTime()) / 1000)

/**
 * Whether the reading admits: its sample is `fresh` or `aging`. The sample's time, not the poll's: a poll that re-reads
 * an old sample renews nothing, and a stopped poll or an account that left the registry stops admitting as it ages.
 */
export const isFresh = (reading: Sampled, now: Date): boolean => {
  const tier = readingFreshness(reading, now)
  return tier === 'fresh' || tier === 'aging'
}

/**
 * Whether the account is closed on its weekly window: the package's verdict is closed and its reason is the weekly ceiling or
 * the allowance held back against it (`packages/accounts/src/status.ts` words them `weekly at …` and `holding the unused …`),
 * or the weekly window is at 100 %. A 5-hour window, a mode, a login or a missing sample close an account for another reason.
 */
const closedOnWeekly = (reading: AccountReading): boolean => {
  if ((reading.weeklyUsed ?? 0) >= 100) return true
  return !reading.open && /^(weekly at |holding the unused )/.test(reading.closedWhy ?? '')
}

/**
 * Whether the Claude accounts are short: every account that could take work (enabled, signed in, a fresh reading) is closed on
 * its weekly window, and there is at least one. It is read off the readings `pickAccount` reads, so what admission would
 * refuse for the week is what the open seat takes (`FACTORY_OPEN_WHEN=claude-short`). No such account, or one still open or
 * closed for another reason, is not short.
 */
export function claudeShort(readings: readonly AccountReading[], now: Date): boolean {
  const usable = readings.filter((r) => r.enabled && r.authOk && isFresh(r, now))
  return usable.length > 0 && usable.every(closedOnWeekly)
}

/**
 * The reading as the owner's own session takes it: an account that only the order for short weeks closes for the bulk lane
 * (the package words it `short week: …`, and any reason of the account's own comes first) is open to him, as the
 * interactive lane is. A chat he writes in is him, not a lead.
 */
export const forOwner = (reading: AccountReading): AccountReading =>
  !reading.open && reading.closedWhy?.startsWith('short week:')
    ? { ...reading, open: true, closedWhy: null, opensAt: null }
    : reading

export interface PickInput {
  readings: readonly AccountReading[]
  /** leads started on an account after its latest sample: the sample does not show them yet */
  loaded: ReadonlySet<string>
  /** leads that hold a claim on each account now */
  leads: ReadonlyMap<string, number>
  now: Date
  /**
   * The accounts the candidate's project allows (`accounts` of its `project.yaml`): only their readings are candidates. Null,
   * absent or empty: every account, as before.
   */
  allowed?: readonly string[] | null
}

export type Pick = { picked: AccountReading } | { picked: null; why: string; opensAt: Date | null }

/** Why a reading takes no work: the package's reason, or its own limit when the package says open but the account is spent. */
const reasonOf = (r: AccountReading, now: Date): string =>
  r.open && isSpent(r, now) ? `spent: ${spentWhy(r, now)}` : (r.closedWhy ?? 'closed')
const opensOf = (r: AccountReading, now: Date): Date | null =>
  r.open && isSpent(r, now) ? spentOpensAt(r, now) : r.opensAt

/** The listed names no reading carries: an account that left the registry, or a misspelt one. */
export const unknownAccounts = (allowed: readonly string[], readings: readonly AccountReading[]): string[] =>
  allowed.filter((name) => !readings.some((r) => r.account === name))

/**
 * The wait of a project that lists its accounts, when none of them is free, whatever kept each out: it names the list,
 * each listed account's reason, a name no reading carries, and who ends the wait: the first listed account that opens.
 */
function listedWait(allowed: readonly string[], readings: readonly AccountReading[], now: Date): Pick {
  const listed = allowed.flatMap((name) => readings.find((r) => r.account === name) ?? [])
  const reasons = listed.map((r) =>
    !isFresh(r, now)
      ? `${r.account} has no fresh reading`
      : r.open && !isSpent(r, now)
        ? `${r.account} took a lead since its last sample`
        : `${r.account} ${reasonOf(r, now)}`,
  )
  const missing = unknownAccounts(allowed, readings)
  if (missing.length > 0) reasons.push(`no reading carries ${missing.join(', ')}`)
  const opening = listed
    .flatMap((r) => {
      const at = isFresh(r, now) ? opensOf(r, now) : null
      return at ? [{ account: r.account, at }] : []
    })
    .toSorted((a, b) => a.at.getTime() - b.at.getTime())[0]
  const ends = opening ? `${opening.account}, which opens at ${whenWords(opening.at)}` : 'whichever of them opens first'
  return {
    picked: null,
    why: `no account of the project's list (${allowed.join(', ')}) is free: ${reasons.join('; ')}; it waits for the first listed account to open: ${ends}`,
    opensAt: opening?.at ?? null,
  }
}

/**
 * The first open account of the package's order for the lane, among the fresh readings; of two in one place, the one that
 * carries fewer leads. With `allowed`, only those accounts are looked at, and with none of them free the wait is theirs
 * (`listedWait`): the lead never leaves the list. An account with a 5-hour window above `SAMPLE_PACE_ABOVE` takes one new lead per sample: while a
 * lead started after the latest sample is not in it yet, it is not offered again; any other open account takes a lead
 * whatever number it runs.
 * Never spills: with nothing open the answer names why and, when a reading says so, when the first account opens.
 */
export function pickAccount(input: PickInput): Pick {
  const { now } = input
  const allowed = input.allowed && input.allowed.length > 0 ? input.allowed : null
  const readings = allowed ? input.readings.filter((r) => allowed.includes(r.account)) : input.readings
  const fresh = readings.filter((r) => isFresh(r, now))
  if (fresh.length === 0 && !allowed) {
    return { picked: null, why: 'no fresh usage reading of any account', opensAt: null }
  }
  const open = fresh.filter((r) => r.open && !isSpent(r, now))
  const free = open.filter((r) => !(input.loaded.has(r.account) && pacedBySample(r)))
  const heldBy = (account: string) => input.leads.get(account) ?? 0
  const place = (r: AccountReading) => r.position ?? Number.MAX_SAFE_INTEGER
  const best = free.toSorted(
    (a, b) => place(a) - place(b) || heldBy(a.account) - heldBy(b.account) || a.account.localeCompare(b.account),
  )[0]
  if (best) return { picked: best }
  if (allowed) return listedWait(allowed, readings, now)
  if (open.length > 0) {
    return { picked: null, why: 'the open accounts took a lead since their last sample', opensAt: null }
  }
  // An account the package calls open but its own limit spent is closed here: its figures say why and when it opens.
  const times = fresh.flatMap((r) => opensOf(r, now) ?? []).sort((a, b) => a.getTime() - b.getTime())
  const why = `every account is closed: ${fresh.map((r) => `${r.account} ${reasonOf(r, now)}`).join('; ')}`
  return { picked: null, why, opensAt: times[0] ?? null }
}

/** The order of the open accounts as the readings carry it, best first: what `factory capacity get` shows as the rank. */
export function orderOf(readings: readonly AccountReading[]): { account: string; reason: string; weight: null }[] {
  return readings
    .filter((r) => r.open && r.position !== null)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((r) => ({ account: r.account, reason: r.reason ?? '', weight: null }))
}
