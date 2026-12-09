import type { OwnerActor } from '../../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import {
  AWAY_MAX_DAYS,
  type AwayLogEntry,
  type AwayRecord,
  type AWAY_REACH,
  type AWAY_STATES,
  type AWAY_WORK,
} from '@software-factory/contract'

const DAY_MS = 86_400_000

export type AwayReach = (typeof AWAY_REACH)[number]
export type AwayWork = (typeof AWAY_WORK)[number]
export type AwayState = (typeof AWAY_STATES)[number]

/** The owner's record of being away (`packages/contract/src/away.ts`), with times as dates. */
export interface Away {
  from: Date
  until: Date
  reach: AwayReach
  workRepos: AwayWork
  freeze: readonly string[]
  creditCapUsd: number | null
  /** the key's rolling 30-day spend when the cap was set: the cap counts the rise over it; null with no cap */
  creditBaselineUsd: number | null
  signed: readonly string[]
  letterTz: string
  setBy: OwnerActor
  setAt: Date
  reason: string | null
  endedAt: Date | null
  endedBy: OwnerActor | null
}

/** One line of the history: a set (the record as it was set) or an end (the record as it ended). */
export interface AwayLog {
  at: Date
  kind: AwayLogEntry['kind']
  by: OwnerActor
  record: Away
}

/** A record as the contract and the log keep it: times as ISO text. */
export const awayToRecord = (a: Away): AwayRecord => ({
  from: a.from.toISOString(),
  until: a.until.toISOString(),
  reach: a.reach,
  workRepos: a.workRepos,
  freeze: [...a.freeze],
  creditCapUsd: a.creditCapUsd,
  creditBaselineUsd: a.creditBaselineUsd,
  signed: [...a.signed],
  letterTz: a.letterTz,
  setBy: a.setBy,
  setAt: a.setAt.toISOString(),
  reason: a.reason,
  endedAt: a.endedAt?.toISOString() ?? null,
  endedBy: a.endedBy,
})

export const awayFromRecord = (r: AwayRecord): Away => ({
  ...r,
  from: new Date(r.from),
  until: new Date(r.until),
  setAt: new Date(r.setAt),
  endedAt: r.endedAt === null ? null : new Date(r.endedAt),
})

/** Where the record stands at `now`: before `from` it is scheduled, between `from` and `until` active, and after `until` or the end mark ended. */
export const awayStateAt = (away: Away, now: Date): AwayState => {
  if (away.endedAt !== null && away.endedAt.getTime() <= now.getTime()) return 'ended'
  if (now.getTime() >= away.until.getTime()) return 'ended'
  return now.getTime() < away.from.getTime() ? 'scheduled' : 'active'
}

/** The host's time zone, the letter's default. */
export const hostTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

const validZone = (zone: string): boolean => {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone !== ''
  } catch {
    return false
  }
}

const parseTime = (field: string, text: string, example: Date): Result<Date, PortError> => {
  const at = new Date(text)
  return Number.isNaN(at.getTime())
    ? err(portError('refused', `${field} must be an ISO time such as ${example.toISOString()}`))
    : ok(at)
}

export interface AwaySetInput {
  from: string | null
  until: string
  reach: AwayReach
  workRepos: AwayWork
  freeze: readonly string[]
  letterTz: string | null
  /** the cap on the metered credit for the whole window, in dollars; null: none */
  creditCapUsd: number | null
  reason: string | null
  by: OwnerActor
}

/**
 * The record a set builds at `now`, or the refusal with the command that works: an `until` that is no time or is already past,
 * a `from` at or after `until`, a span over the longest away, a time zone that is no IANA name. `hostZone` is the letter's
 * default zone. The reason is one line, null when blank. `spendUsd` is the key's rolling 30-day spend now (null: no fresh
 * snapshot): it becomes the baseline of a cap, and a cap cannot be set without it.
 */
export function buildAway(
  input: AwaySetInput,
  now: Date,
  hostZone: string,
  spendUsd: number | null,
): Result<Away, PortError> {
  const weekAhead = new Date(now.getTime() + 7 * DAY_MS)
  const from = input.from === null ? ok(now) : parseTime('from', input.from, now)
  if (!from.ok) return from
  const until = parseTime('until', input.until, weekAhead)
  if (!until.ok) return until
  const fromFlag = input.from === null ? '' : ` --from ${from.value.toISOString()}`
  const later = new Date(Math.max(now.getTime(), from.value.getTime()) + 7 * DAY_MS)
  if (until.value.getTime() <= now.getTime())
    return err(
      portError(
        'refused',
        `until ${until.value.toISOString()} is already past: factory away set${fromFlag} --until ${later.toISOString()}`,
      ),
    )
  if (from.value.getTime() >= until.value.getTime())
    return err(
      portError(
        'refused',
        `from ${from.value.toISOString()} is not before until ${until.value.toISOString()}: factory away set --from ${from.value.toISOString()} --until ${new Date(from.value.getTime() + 7 * DAY_MS).toISOString()}`,
      ),
    )
  if (until.value.getTime() - from.value.getTime() > AWAY_MAX_DAYS * DAY_MS)
    return err(
      portError(
        'refused',
        `an away lasts at most ${AWAY_MAX_DAYS} days: factory away set --from ${from.value.toISOString()} --until ${new Date(from.value.getTime() + AWAY_MAX_DAYS * DAY_MS).toISOString()}`,
      ),
    )
  const letterTz = input.letterTz?.trim() || hostZone
  if (!validZone(letterTz))
    return err(
      portError(
        'refused',
        `letterTz ${letterTz} is no IANA time zone name: factory away set --letter-tz ${hostZone} --until ${input.until}`,
      ),
    )
  if (input.creditCapUsd !== null && spendUsd === null)
    return err(
      portError(
        'refused',
        `no fresh spend snapshot to start the credit cap from: factory away set --until ${until.value.toISOString()} (no cap), or the same with --credit-cap-usd ${input.creditCapUsd} once the spend snapshot is fresh`,
      ),
    )
  return ok({
    from: from.value,
    until: until.value,
    reach: input.reach,
    workRepos: input.workRepos,
    freeze: [...new Set(input.freeze)],
    creditCapUsd: input.creditCapUsd,
    creditBaselineUsd: input.creditCapUsd === null ? null : spendUsd,
    signed: [],
    letterTz,
    setBy: input.by,
    setAt: now,
    reason: input.reason?.replace(/\s+/g, ' ').trim() || null,
    endedAt: null,
    endedBy: null,
  })
}

/** The credit cap against the spend now: the rise over the baseline, and whether the cap refuses. */
export interface CreditStanding {
  capUsd: number
  baselineUsd: number
  /** null: no fresh snapshot, which holds the cap shut (fail closed) */
  spentUsd: number | null
  held: boolean
}

/** The standing of a record's cap at `spendUsd` (the key's rolling 30-day figure, null when stale); null for a record with no cap. */
export function creditStanding(away: Away, spendUsd: number | null): CreditStanding | null {
  if (away.creditCapUsd === null || away.creditBaselineUsd === null) return null
  const spentUsd = spendUsd === null ? null : spendUsd - away.creditBaselineUsd
  return {
    capUsd: away.creditCapUsd,
    baselineUsd: away.creditBaselineUsd,
    spentUsd,
    held: spentUsd === null || spentUsd >= away.creditCapUsd,
  }
}

/** The next 07:00 on the host's clock after `now`: when a refused call is asked again. */
export function nextSevenAm(now: Date): Date {
  const at = new Date(now)
  at.setHours(7, 0, 0, 0)
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1)
  return at
}

const dollars = (usd: number): string => `$${usd.toFixed(2)}`

/**
 * Why a call to the metered API is refused now, with when to ask again, or null: no record, no cap, a window that is not
 * active, or a rise still under the cap. A stale or missing snapshot refuses while a cap is active (fail closed, as the
 * gateway's wallet gate does).
 */
export function creditHold(
  away: Away | null,
  now: Date,
  spendUsd: number | null,
): { detail: string; retryAfterMs: number } | null {
  if (away === null || awayStateAt(away, now) !== 'active') return null
  const standing = creditStanding(away, spendUsd)
  if (standing === null || !standing.held) return null
  const retryAfterMs = nextSevenAm(now).getTime() - now.getTime()
  const detail =
    standing.spentUsd === null
      ? `the away credit cap holds every call: the spend snapshot is stale or missing; asked again at 07:00`
      : `the away credit cap of ${dollars(standing.capUsd)} is reached (${dollars(standing.spentUsd)} since it was set); asked again at 07:00`
  return { detail, retryAfterMs }
}
