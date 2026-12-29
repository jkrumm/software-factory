import * as z from 'zod'
import { CheckpointName, LaneName } from './lane.ts'
import { CureText } from './limit-cure.ts'
import { NotBefore } from './not-before.ts'
import { QualityIssue } from './quality.ts'
import { BARE_TIERS, EFFORTS, RoleName } from './roles.ts'
import { ResolvedSeat, SeatInput } from './seat.ts'

/** The most Issues one request (issue new, settle, after, defer) or one plan row may wait for; the plan check and the API share it. */
export const MAX_AFTER_IDS = 20

/** Marks a string as an Issue id for the CLI (help, and `12` written as `issue_12` before it is sent); no validation. */
export const ISSUE_ID_META = { description: 'an Issue id', 'x-id': 'issue' } as const

/** `issue_12` or the bare `12`: every Issue a client names in a body takes both. */
export const IssueRefInput = z
  .string()
  .regex(/^(issue_)?[1-9][0-9]*$/, 'an Issue is issue_<n> or <n>')
  .meta(ISSUE_ID_META)

const Call = z.string().trim().min(1).max(128)
/** the keys the filing contract recommends (`FACTS_KEYS`, which a test holds equal): any other is passed on too */
const FactsInput = z
  .record(z.string(), z.unknown())
  .meta({ 'x-shape': '{why, what, change, acceptance, decided, not}' })
/** the longest short name of a change (`short` on every read) */
export const ISSUE_NAME_MAX = 60
/** A name as a filer gives it: never refused for its length, the server cuts it (`kernel/name.ts`). */
export const NameInput = z
  .string()
  .max(512)
  .meta({ description: 'short name of the change: at most 60 characters, a thing or an effect' })

/** the longest `text` an Issue is filed with */
export const NEW_ISSUE_TEXT_MAX = 20_000
const Text = z.string().trim().min(1).max(NEW_ISSUE_TEXT_MAX)
/** the longest Spec an Issue is filed with (the artifact limit) and the longest title it gets */
export const NEW_ISSUE_SPEC_MAX = 1_000_000
export const NEW_ISSUE_SPEC_TITLE_MAX = 200

/**
 * `issue new`: the owner files an Issue. `repo` is an absolute path inside a configured source root or a repo's directory
 * name; the server resolves it (422 `repo_outside_roots`). The same `key` again files nothing and answers `filed: false`.
 */
export const NewIssueBody = z
  .strictObject({
    repo: z.string().trim().min(1).max(1024),
    title: z.string().trim().min(1).max(512),
    /** the short name pages show: a thing or an effect; none: made from the title */
    name: NameInput.optional(),
    /** what the lead is told besides the title: a JSON object of named facts */
    facts: FactsInput.optional(),
    /** the lead's tier and effort: `{tier, effort}` or `{role}`; checked by the server (422 `seat_refused`, naming the field) */
    seat: SeatInput.optional(),
    /** the resource it runs in; the repo's `project.yaml` `lanes:` caps how many leads of a lane run at once */
    lane: LaneName.optional(),
    /** `gate`: its lead owes a one-page Spec and waits for the owner's verdict; `spec` is read as none */
    checkpoint: CheckpointName.optional(),
    /** a document the filer already wrote (markdown): stored as a Report of the Issue; nothing waits on it */
    spec: z.string().trim().min(1).max(NEW_ISSUE_SPEC_MAX).optional(),
    /** its title; default: the first `# ` heading of the document, else the Issue title */
    specTitle: z.string().trim().min(1).max(NEW_ISSUE_SPEC_TITLE_MAX).optional(),
    text: Text.optional(),
    key: z.string().trim().min(1).max(200).optional(),
    /** `request` is a person's ask; `alert` is something that broke: an incident under the owner's token, a bug from the orchestrator */
    source: z.enum(['request', 'alert']).optional(),
    after: z.array(IssueRefInput).max(MAX_AFTER_IDS).optional(),
    /** the Issue waits for nothing; like `after`, this states its edges and settling adds none */
    alone: z.boolean().optional(),
    /** dated work, as a plan row's `not_before` (an ISO date or datetime, UTC without an offset): queued and no lead until then */
    notBefore: NotBefore.optional(),
    /** the running plan the work belongs to, as `<project>/<plan>` (404 `unknown_plan`; closed: 409 `plan_not_open`) */
    plan: z.string().trim().min(1).max(512).optional(),
    /** the limit the Issue cures, as `<limit>[:<project>]`: it goes first by itself while that limit holds */
    cures: CureText.optional(),
  })
  .meta({ id: 'NewIssueBody' })

/** `issue` is the Issue's id as a string; `id` is the same id, the key the other verbs' `issue` object carries (read `.id`). */
export const NewIssueAnswer = z
  .object({
    issue: z.string(),
    id: z.string(),
    state: z.string(),
    filed: z.boolean(),
    /** the seat the Issue got; absent when it has none */
    seat: ResolvedSeat.optional(),
    /** one line on why that seat is not the one asked for; absent when it is, and on a replayed key (`filed: false`), which reads no seat */
    seatNotice: z.string().optional(),
    /** one line: what a seat of this tier cost per Issue over the last 7 days beside the lead row's; absent without a seat or when the usage schema cannot be read */
    seatCost: z.string().optional(),
    /** one line when the filing was changed on the way in: the orchestrator's `--source alert` is filed as a bug */
    notice: z.string().optional(),
    /** what the filing leaves its lead without (`filingAdvice`); the Issue is filed all the same; absent when there is nothing to say */
    advice: z.array(z.string()).optional(),
    /** the plan the Issue is in and its rank among all plans (null: unranked); absent outside a plan */
    plan: z.object({ id: z.string(), rank: z.number().int().positive().nullable() }).optional(),
  })
  .meta({ id: 'NewIssueAnswer' })

/**
 * `issue amend`: what an Issue was filed with changes, before its lead starts (the brief quotes the latest) or after (the
 * lead hears a note). `facts` is the whole new object, `set` changes single keys, `text` the free text; edges, seat and
 * title keep their verbs.
 */
export const AmendBody = z
  .strictObject({
    /** the whole new facts object; every key of the old one that it does not name is removed (the plan steward's key stays) */
    facts: FactsInput.optional(),
    /** `<key>=<value>`, once per key; an empty value removes the key. Not with facts */
    set: z.array(z.string().min(2).max(NEW_ISSUE_TEXT_MAX)).max(50).optional(),
    /** the new free text (what `issue new --text` filed) */
    text: Text.optional(),
    /** why it changed: the lead reads it with the change */
    reason: z.string().trim().min(1).max(4_000),
    call: Call.optional(),
  })
  .meta({ id: 'AmendBody' })

/** `issue name`: the short name pages show for a change, set or changed after filing. */
export const NameBody = z.strictObject({ name: NameInput.min(1), call: Call.optional() }).meta({ id: 'NameBody' })

/** `issue pause`: the owner puts a started Issue into a wait that only his word, or `until`, ends. */
export const PauseBody = z
  .strictObject({
    reason: z.string().trim().min(1).max(4_000),
    until: z.iso.datetime({ offset: true }).optional(),
    call: Call.optional(),
    /** press the stop key of the lead's terminal too, after the pause is stored */
    now: z.boolean().optional(),
  })
  .meta({ id: 'PauseBody' })

/** `issue cancel`: the owner ends an Issue; the machine finalizes its lead, worktree and claim. */
export const CancelBody = z
  .strictObject({
    /** why; absent only with `by`, which says it */
    reason: z.string().trim().min(1).max(4_000).optional(),
    /** the work shipped outside the factory (the reason says where): an `after_needs: shipped` row that waited for it is released */
    shippedElsewhere: z.boolean().optional(),
    /** the Issue that keeps the work of this open duplicate: its dependents move there, as `issue supersede` does */
    by: IssueRefInput.optional(),
    /** also cancels every Issue that needs this one, transitively, that no lead has started (owner and orchestrator only) */
    cascade: z.boolean().optional(),
    call: Call.optional(),
  })
  .refine((body) => body.reason !== undefined || body.by !== undefined || body.cascade === true, {
    message: 'give reason, or by naming the Issue that keeps the work',
    path: ['reason'],
  })
  .refine((body) => !body.cascade || (body.by === undefined && !body.shippedElsewhere), {
    message: 'cascade is for work that is gone: not with by or shippedElsewhere, which keep it',
    path: ['cascade'],
  })
  .meta({ id: 'CancelBody' })

/**
 * `issue refile`: a new Issue with the filed text, kind, edges, seat and plan row of one closed `dropped` or `cancelled`;
 * what needed the old one needs the new one.
 */
export const RefileBody = z
  .strictObject({
    /** default: the old title */
    title: z.string().trim().min(1).max(512).optional(),
    /** `{tier, effort}` or `{role}`; default: the old Issue's seat */
    seat: SeatInput.optional(),
    /** why it is filed again: the new lead reads it */
    reason: z.string().trim().min(1).max(4_000).optional(),
    call: Call.optional(),
  })
  .meta({ id: 'RefileBody' })

/** `issue` and `id` are the new Issue (as in `NewIssueAnswer`); `from` is the one it replaces. */
export const RefileAnswer = z
  .object({
    issue: z.string(),
    id: z.string(),
    from: z.string(),
    state: z.string(),
    /** false when the call was recorded before */
    filed: z.boolean(),
    /** how many Issues now need the new one instead */
    moved: z.number().int(),
    seat: ResolvedSeat.optional(),
    seatNotice: z.string().optional(),
    notice: z.string().optional(),
  })
  .meta({ id: 'RefileAnswer' })

/**
 * `issue withdraw`: the filer of a signal takes back the Issue it made, before a lead takes it. `from` is the source the
 * signal was filed under (`agent:<repo>`); the server refuses unless it is the Issue's one and only signal source.
 */
export const WithdrawBody = z
  .strictObject({
    from: z.string().regex(/^agent:[A-Za-z0-9._-]{1,64}$/, 'agent:<repo>'),
    reason: z.string().trim().min(1).max(4_000),
    call: Call.optional(),
  })
  .meta({ id: 'WithdrawBody' })

/**
 * `issue seat`: sets the lead's seat of an Issue no lead is working: `tier` and `effort` together, or a `role` of the
 * table (resolved now, as at filing). The server checks the shape (422 `seat_refused`, naming the field).
 */
export const SeatBody = z
  .strictObject({
    tier: z.enum(BARE_TIERS).optional(),
    effort: z.enum(EFFORTS).optional(),
    role: RoleName.optional(),
    /** a lead that struggles on this seat is moved up: from the light row to the lead row, from the lead row to the strong row */
    moveUp: z.boolean().optional(),
    /** one sentence on what the work needs; without it a tier above the lead row's is stored as the lead row with `moveUp` */
    why: z.string().optional(),
    call: Call.optional(),
  })
  .meta({ id: 'SeatBody' })

/** The orchestrator steering a lead on the owner's token: not an owner touch. */
const Via = z.enum(['orchestrator'])

/** `issue note`: a note for the lead of an Issue (the owner's, or an agent's fenced as data). With `wake` (owner only), a wait the owner may end is ended too. A closed Issue refuses it. */
export const NoteBody = z
  .strictObject({ text: Text, wake: z.boolean().optional(), call: Call.optional(), via: Via.optional() })
  .meta({ id: 'NoteBody' })

/** What a note did: `woken` is false with the machine's reason in `detail` when the wake was refused; the note stays. */
export const NoteAnswer = z
  .object({
    noted: z.boolean(),
    woken: z.boolean(),
    detail: z.string().nullable(),
    issue: QualityIssue,
  })
  .meta({ id: 'NoteAnswer' })

/**
 * `issue answer`: the legacy form for an Issue's open Decision. Iris sends `{id: callId, answer}`: `id` is the older
 * name of `call`, and a body property `id` would be a second `--id` beside the path's, so the body is loose (an unknown
 * key is accepted, not documented) instead of declaring it. An answer is idempotent by its Decision, so `call` changes nothing.
 */
export const IssueAnswerBody = z
  .looseObject({
    answer: Text,
    decision: z.string().trim().min(1).max(128).optional(),
    call: Call.optional(),
  })
  .meta({ id: 'IssueAnswerBody' })

/** `session note`: a note typed to a lead by its session key. `id` is the legacy name of `call`. */
export const SessionNoteBody = z
  .strictObject({ text: Text, call: Call.optional(), id: Call.optional(), via: Via.optional() })
  .meta({ id: 'SessionNoteBody' })
