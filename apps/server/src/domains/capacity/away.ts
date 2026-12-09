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
  reason: string | null
  by: OwnerActor
}

/**
 * The record a set builds at `now`, or the refusal with the command that works: an `until` that is no time or is already past,
 * a `from` at or after `until`, a span over the longest away, a time zone that is no IANA name. `hostZone` is the letter's
 * default zone. The reason is one line, null when blank.
 */
export function buildAway(input: AwaySetInput, now: Date, hostZone: string): Result<Away, PortError> {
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
  return ok({
    from: from.value,
    until: until.value,
    reach: input.reach,
    workRepos: input.workRepos,
    freeze: [...new Set(input.freeze)],
    creditCapUsd: null,
    signed: [],
    letterTz,
    setBy: input.by,
    setAt: now,
    reason: input.reason?.replace(/\s+/g, ' ').trim() || null,
    endedAt: null,
    endedBy: null,
  })
}
