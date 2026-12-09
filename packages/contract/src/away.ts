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
 * a time; a new set replaces it and the log keeps both. `creditCapUsd` is the metered API credit the factory may spend over the
 * whole window and `creditBaselineUsd` the key's rolling 30-day spend when it was set (both null with no cap); `signed` holds the
 * commands he signed for the time he is away, normalized (`factory away set --sign`): an approval Errand whose command is exactly
 * one of them runs by itself. `endedAt` is the end mark of `factory away end`: null while none was set.
 */
export const AwayRecord = z
  .object({
    from: z.string(),
    until: z.string(),
    reach: z.enum(AWAY_REACH),
    workRepos: z.enum(AWAY_WORK),
    freeze: z.array(z.string()),
    creditCapUsd: z.number().nullable(),
    creditBaselineUsd: z.number().nullable().default(null),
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

/**
 * One line of the history: a set (with the record as it was set), an end (with the record as it ended), a drain (the
 * projects the away drained, with the record that drained them) or a lift (the projects whose away drain it lifted).
 * `projects` is empty for a set and an end.
 */
export const AwayLogEntry = z
  .object({
    at: z.string(),
    kind: z.enum(['set', 'end', 'drain', 'lift']),
    by: AwayActor,
    record: AwayRecord,
    projects: z.array(z.string()).default([]),
  })
  .meta({ id: 'AwayLogEntry' })
export type AwayLogEntry = z.infer<typeof AwayLogEntry>

/**
 * The credit cap against the spend now: `spentUsd` is the rise of the key's rolling 30-day figure over the baseline (null when
 * the snapshot is stale or missing, which refuses every call while the cap is active), `held` whether the cap refuses now.
 */
export const AwayCredit = z
  .object({
    capUsd: z.number(),
    baselineUsd: z.number(),
    spentUsd: z.number().nullable(),
    held: z.boolean(),
  })
  .meta({ id: 'AwayCredit' })
export type AwayCredit = z.infer<typeof AwayCredit>

/** The record and its state now; both null before anyone set one. `credit` is there while a cap is set. `log` is there when it was asked for, newest first. */
export const AwayView = z
  .object({
    state: z.enum(AWAY_STATES).nullable(),
    record: AwayRecord.nullable(),
    credit: AwayCredit.nullable().optional(),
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
    /** commands signed for the time away, each matched exactly (whitespace collapsed, no trailing `;`), never as a pattern; `factory away set --sign '<command>'`, repeatable */
    sign: z.array(z.string().min(1).max(1000)).max(50).default([]),
    /** the projects that freeze while away */
    freeze: z
      .array(z.string().min(1).max(100))
      .max(50)
      .default([...AWAY_FREEZE_DEFAULT]),
    /** an IANA time zone name the letter is cut in; absent: the host's */
    letterTz: z.string().max(64).nullable().default(null),
    /** the most metered API credit, in dollars, the factory may spend from `from` to `until`; absent: no cap */
    creditCapUsd: z.number().positive().max(100_000).nullable().default(null),
    reason: z.string().max(AWAY_REASON_MAX).nullable().default(null),
  })
  .meta({ id: 'AwaySetBody' })
export type AwaySetBody = z.infer<typeof AwaySetBody>

export const AwayQuery = z.object({ log: z.enum(['true']).optional() })

/** `GET /v1/away/letter`: the date asked for, `YYYY-MM-DD` in the record's zone; absent: today. */
export const AwayLetterQuery = z.object({ date: z.string().max(10).optional() })

/**
 * One away letter: `source` `log` is the page the queue kept (its `status` how the send stands), `preview` is today's letter built
 * now and sent nowhere. `letter` is null when no letter was kept for that date.
 */
export const AwayLetterView = z
  .object({
    letter: z
      .object({
        day: z.string(),
        text: z.string(),
        source: z.enum(['log', 'preview']),
        status: z.enum(['pending', 'sent', 'failing', 'cancelled', 'preview']),
        sentAt: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'AwayLetterView' })
export type AwayLetterView = z.infer<typeof AwayLetterView>
