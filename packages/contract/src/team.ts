import * as z from 'zod'

/**
 * The team's verbs (`factory team log|refer|take|decline|note|pause|resume`): how a member, a planning session and the owner
 * write to the team record. A field a refusal names is checked by the handler (422), never by a refinement, so the CLI's
 * generated flags stay plain.
 */

/** How a shift ended; the server's record holds the same five (`domains/team/record.ts`; a test keeps the two equal). */
export const TEAM_END_STATES = ['acted', 'nothing', 'handed', 'needs-owner', 'failed'] as const

/** A shift's closing line is one sentence of a member's: at most this many characters. */
export const TEAM_LINE_MAX = 280

const Text = z.string().trim().min(1)
const Name = z.string().trim().min(1).max(60)

/** `team log`: the closing line of a shift. A member logs as itself; the owner and the orchestrator name the member. */
export const TeamLogBody = z
  .strictObject({
    member: Name.optional(),
    endState: z.enum(TEAM_END_STATES),
    line: Text.max(TEAM_LINE_MAX),
    issues: z.array(Text.max(80)).max(20).optional(),
    /** the shift the line closes; a retry of the same shift is one line */
    shift: Name.optional(),
  })
  .meta({ id: 'TeamLogBody' })

export const TeamLogAnswer = z
  .object({ member: z.string(), shift: z.string(), endState: z.enum(TEAM_END_STATES), replayed: z.boolean() })
  .meta({ id: 'TeamLogAnswer' })

/** `team refer`: ask a member, or `planning`, for one thing about a subject, by a date. Every field but `evidence` is required. */
export const TeamReferBody = z
  .strictObject({
    to: Name,
    /** an Issue (`issue_12`) or a short subject */
    about: Text.max(500),
    /** one verb of the receiver, with what it should do */
    ask: Text.max(300),
    /** an ISO date (`2026-12-08`, the end of that day UTC) or an instant with its offset; it must be ahead */
    by: Text.max(40),
    /** a read or an Issue that shows why */
    evidence: Text.max(2_000).optional(),
  })
  .meta({ id: 'TeamReferBody' })

export const TeamReferAnswer = z
  .object({
    referral: z.string(),
    from: z.string(),
    to: z.string(),
    by: z.string(),
    /** the receiver whose wake queue took it (no one else's does); null: it is paused, or planning, and nothing was queued */
    woke: z.string().nullable(),
    /** the end of the receiver's budget park, when the kept wake starts its shift; absent when it is awake or paused */
    wakesAt: z.iso.datetime().optional(),
    /** a referral to planning about a plan, or an Issue of one, that a chat holds */
    holder: z.object({ chat: z.number().int(), plan: z.string() }).optional(),
  })
  .meta({ id: 'TeamReferAnswer' })

/** `team take`: the receiver accepts a referral. A member takes as itself; the owner and the orchestrator name the receiver (`planning` too). */
export const TeamTakeBody = z
  .strictObject({ referral: Text.max(200), member: Name.optional() })
  .meta({ id: 'TeamTakeBody' })

/** `team decline`: the receiver refuses a referral, with the reason. */
export const TeamDeclineBody = z
  .strictObject({ referral: Text.max(200), reason: Text.max(1_000), member: Name.optional() })
  .meta({ id: 'TeamDeclineBody' })

export const TeamAnswerReply = z
  .object({ referral: z.string(), member: z.string(), answer: z.enum(['taken', 'declined']), replayed: z.boolean() })
  .meta({ id: 'TeamAnswerReply' })

/** `team note`: free words from anyone. Only the owner's wakes a member: the Queue Manager (`app/loops/team.ts`). */
export const TeamNoteBody = z.strictObject({ text: Text.max(4_000) }).meta({ id: 'TeamNoteBody' })
export const TeamNoteReply = z.object({ member: z.string(), noted: z.literal(true) }).meta({ id: 'TeamNoteReply' })

const Pause = z.object({ reason: z.string(), by: z.string(), at: z.string() })

/** The stops now in force. */
export const TeamPauseView = z
  .object({ all: Pause.nullable(), members: z.record(z.string(), Pause) })
  .meta({ id: 'TeamPauseView' })

/** `team pause`: stop a member or the whole team (`all`), with the reason; the setter is recorded. Exactly one of `member` and `all`. */
export const TeamPauseBody = z
  .strictObject({ member: Name.optional(), all: z.boolean().optional(), reason: Text.max(1_000) })
  .meta({ id: 'TeamPauseBody' })

/** `team resume`: lift a member's stop, or every stop (`all`). Exactly one of `member` and `all`. */
export const TeamResumeBody = z
  .strictObject({ member: Name.optional(), all: z.boolean().optional() })
  .meta({ id: 'TeamResumeBody' })

export const TeamPauseReply = z
  .object({ target: z.string(), by: z.string(), pause: TeamPauseView })
  .meta({ id: 'TeamPauseReply' })
