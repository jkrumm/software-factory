import * as z from 'zod'

/** Who may be told while the owner is away: his letter reaches him, or nothing does. */
export const AWAY_REACH = ['letter', 'none'] as const
/** What work repos do while he is away: their Issues park, or they run as on any day. */
export const AWAY_WORK = ['park', 'run'] as const
/** The state of the record at a time: derived from `from`, `until` and the end mark, never stored. */
export const AWAY_STATES = ['scheduled', 'active', 'ended'] as const
/** The longest an away may last, from its `from` to its `until`. */
export const AWAY_MAX_DAYS = 60
export const AWAY_REASON_MAX = 500
/** The project names an away freezes when none is given. */
export const AWAY_FREEZE_DEFAULT = ['software-factory'] as const

const AwayActor = z.enum(['owner', 'orchestrator', 'owner:hermes'])

/**
 * The owner's one record of being away: the span, who may reach him, what work repos do, which projects freeze. One record at
 * a time; a new set replaces it and the log keeps both. `creditCapUsd` and `signed` stay null and empty until the rows that
 * read them land. `endedAt` is the end mark of `factory away end`: null while none was set.
 */
export const AwayRecord = z
  .object({
    from: z.string(),
    until: z.string(),
    reach: z.enum(AWAY_REACH),
    workRepos: z.enum(AWAY_WORK),
    freeze: z.array(z.string()),
    creditCapUsd: z.number().nullable(),
    signed: z.array(z.string()),
    letterTz: z.string(),
    setBy: AwayActor,
    setAt: z.string(),
    reason: z.string().nullable(),
    endedAt: z.string().nullable(),
    endedBy: AwayActor.nullable(),
  })
  .meta({ id: 'AwayRecord' })
export type AwayRecord = z.infer<typeof AwayRecord>

/** One line of the history: a set (with the record as it was set) or an end (with the record as it ended). */
export const AwayLogEntry = z
  .object({
    at: z.string(),
    kind: z.enum(['set', 'end']),
    by: AwayActor,
    record: AwayRecord,
  })
  .meta({ id: 'AwayLogEntry' })
export type AwayLogEntry = z.infer<typeof AwayLogEntry>

/** The record and its state now; both null before anyone set one. `log` is there when it was asked for, newest first. */
export const AwayView = z
  .object({
    state: z.enum(AWAY_STATES).nullable(),
    record: AwayRecord.nullable(),
    log: z.array(AwayLogEntry).optional(),
  })
  .meta({ id: 'AwayView' })
export type AwayView = z.infer<typeof AwayView>

export const AwaySetBody = z
  .object({
    /** an ISO time; absent: now */
    from: z.string().max(40).nullable().default(null),
    /** an ISO time after now, at most ${AWAY_MAX_DAYS} days after `from` */
    until: z.string().max(40),
    /** who may be told while away: `letter` (the daily letter reaches him) or `none` */
    reach: z.enum(AWAY_REACH).default('letter'),
    /** what work repos do: `park` their Issues or `run` them */
    workRepos: z.enum(AWAY_WORK).default('park'),
    /** the projects that freeze while away */
    freeze: z
      .array(z.string().min(1).max(100))
      .max(50)
      .default([...AWAY_FREEZE_DEFAULT]),
    /** an IANA time zone name the letter is cut in; absent: the host's */
    letterTz: z.string().max(64).nullable().default(null),
    reason: z.string().max(AWAY_REASON_MAX).nullable().default(null),
  })
  .meta({ id: 'AwaySetBody' })
export type AwaySetBody = z.infer<typeof AwaySetBody>

export const AwayQuery = z.object({ log: z.enum(['true']).optional() })
