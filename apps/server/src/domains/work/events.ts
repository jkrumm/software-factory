import {
  EFFORTS,
  Filer,
  ISSUE_KINDS,
  ISSUE_ORIGINS,
  ISSUE_OUTCOMES,
  ISSUE_SIZES,
  LaneName,
  CAUSE_MAX_CHARS,
  MAX_AFTER_IDS,
  MAX_DEFER_GATES,
  OPERATION_MAX_CHARS,
  Measured,
  RELEASE_URGENCIES,
  RESULT_MAX,
  SEAT_WHY_MAX,
  SEEN_BY,
  TIERS,
} from '@software-factory/contract'
import * as z from 'zod'
import { type Actor, MEMBER_NAMES, memberActor, PRODUCTION_ANALYST } from '../../kernel/events.ts'
import { idOf, type IssueId } from '../../kernel/ids.ts'
import { ChangedFact, Sheet } from '../../kernel/sheet.ts'

const text = z.string().trim().min(1)
const attempt = z.number().int().min(1)
/** What caused the fault and which operation failed, on a `shipped` and a `closed`; absent: not said. */
const storedCause = {
  cause: z.string().min(1).max(CAUSE_MAX_CHARS).optional(),
  operation: z.string().min(1).max(OPERATION_MAX_CHARS).optional(),
}

/** The two fields as an event stores them: cut here, a blank one left out. */
export function causeOf(given: { cause?: string; operation?: string }): { cause?: string; operation?: string } {
  const cut = (value: string | undefined, max: number) =>
    value?.replaceAll('\0', '').trim().slice(0, max).toWellFormed().trim()
  const cause = cut(given.cause, CAUSE_MAX_CHARS)
  const operation = cut(given.operation, OPERATION_MAX_CHARS)
  return { ...(cause ? { cause } : {}), ...(operation ? { operation } : {}) }
}
const issueRef = z.custom<IssueId>((value) => typeof value === 'string' && idOf('issue', value) !== null, {
  message: 'not an Issue id',
})
const checkpoint = z.object({ id: text, summary: text })

/** The verdicts on an artifact (`docs/language.md`, Verdict). */
const VERDICTS = ['looks_good', 'with_notes', 'changes', 'no_longer_applies'] as const

/**
 * Every event an Issue takes, with its payload. The words are `docs/language.md`'s; an event that names an attempt, a
 * watch or a wait is for that one only, so a late one changes nothing.
 */
export const PAYLOADS = {
  /** triage made it an Issue: it begins `settling` */
  filed: z.object({
    repo: text,
    title: text,
    /** the short name the filer gave, as stored; absent: reads make one from the title (old events carry none) */
    name: text.optional(),
    kind: z.enum(ISSUE_KINDS),
    origin: z.enum(ISSUE_ORIGINS),
    /** the seat its lead starts on, resolved at filing (old events carry none: the table's lead row) */
    seat: z
      .object({
        tier: z.enum(TIERS),
        effort: z.enum(EFFORTS),
        role: text.optional(),
        moveUp: z.literal(true).optional(),
        /** what the work needs on a seat above the lead row (`seat.why`) */
        why: text.max(SEAT_WHY_MAX).optional(),
      })
      .optional(),
    /** the resource it runs in; the project's `lanes:` cap the leads of a lane (old events carry none) */
    lane: LaneName.optional(),
    /** `gate`: the lead owes a Spec, the ship is refused without one and only the owner's verdict ends its wait; `spec` is read as none (NL64) */
    checkpoint: z.enum(['spec', 'gate']).optional(),
    /** the filer stated the edges (`--after`, or `--alone` for none): they are final, settling adds none */
    edges: z.literal('stated').optional(),
    /** who filed it: the calling session, the plan row or the signal's source (old events and unnamed callers carry none) */
    filer: Filer.optional(),
    /** dated work: no lead is admitted before this instant (`issue new --not-before`) */
    notBefore: z.iso.datetime({ offset: true }).optional(),
    /** the plan it was filed from, as `<project>/<plan>` (`factory.plans.id`); old events and Issues filed outside a plan carry none */
    plan: text.optional(),
    /** the loop whose finding intake filed it from (`LoopFinding.loop`): the queue order puts it behind (old events carry none) */
    loop: text.optional(),
  }),
  /** triage and the chain are done: it may be queued; triage may refine an owner or agent request's kind; `checkpoint` is what events before NL64 carry, and nothing reads it */
  settled: z.object({
    kind: z.enum(ISSUE_KINDS).optional(),
    checkpoint: z.literal('spec').optional(),
    /** triage's judgment of the work's size, kept as it answered it (old events and a rule settle carry none) */
    size: z.enum(ISSUE_SIZES).optional(),
  }),
  /**
   * capacity lets a lead start: the next attempt. `load` is the reading admission decided with (null: none was read); no minute
   * sample shows it, so the self-watch judges a passed gate by this one (old events carry none). `memory` is the same for the
   * memory rule: the gated reading, whose swapouts are not any minute sample's figure. Both are the mini's: `exempt`
   * names a lead they did not hold, one on a lead host (neither rule) or a queued landing (not the load rule, NL90).
   */
  admitted: z.object({
    exempt: z.enum(['lead_host', 'landing']).optional(),
    load: z.number().nullable().optional(),
    memory: z.object({ swapoutMbPer300s: z.number(), swapUsedPct: z.number() }).nullable().optional(),
  }),
  /** the attempt's lead runs in its terminal */
  lead_started: z.object({
    attempt,
    terminal: text,
    /**
     * what the lead started on (old events carry none); `role` is the table row it came from (`lead`, `light`), or the
     * filed seat's role; `rule` is the light rule that chose the seat, set only then: a filed `light` seat has none;
     * `moveUp` is a filed seat that asked to be moved up as the rule's seat is. Only those two are ever moved up
     */
    seat: z
      .object({
        tier: z.enum(TIERS),
        effort: z.enum(EFFORTS),
        role: text.optional(),
        /** the profile id of the program the lead ran, set only when it is not `claude-code`; an event without it ran Claude Code */
        program: text.optional(),
        rule: text.optional(),
        moveUp: z.literal(true).optional(),
        /** the light session that took over a landing: it built nothing, so the seat figures credit the attempt before it */
        landing: z.literal(true).optional(),
      })
      .optional(),
    /** the reviewer row the lead's reviews were assigned (`reviewer` or `reviewer-cheap`); events of 2026-11-17 to 2026-12-18 carry it, nothing writes it now */
    reviewer: text.optional(),
  }),
  /** the attempt's lead was refused at its start, or ended */
  lead_gone: z.object({ attempt, detail: text }),
  /** the attempt ends so the work can go on elsewhere: a restart is not counted, and the next attempt starts from its saved work */
  moved_host: z.object({
    attempt,
    why: z.enum(['drain', 'host_lost', 'to_mini', 'account']),
    detail: text,
    /** the last version the lead had been told of, where the Issue waited: the next brief's news starts after it */
    told: z.number().int().optional(),
  }),
  /** the owner set the seat the next lead starts on, resolved (a role is kept beside what it said); only before a lead works */
  seated: z.object({
    tier: z.enum(TIERS),
    effort: z.enum(EFFORTS),
    role: text.optional(),
    moveUp: z.literal(true).optional(),
    why: text.max(SEAT_WHY_MAX).optional(),
  }),
  /** the short name pages show was set or changed (`issue name`, a plan row's `name:`) */
  named: z.object({ name: text, filer: Filer.optional() }),
  /** an amend or a note is recorded for the lead */
  /** `back`: on stored events only, a note of the Judge that sent a Decision back to its lead */
  noted: z.object({
    text,
    /** the factory's own order to a lead on a drained host: told as an order, and in no later brief */
    drain: z.literal(true).optional(),
    via: z.enum(['orchestrator']).optional(),
    /** a `session note`: it asks for typing, so the lead it names hears it also when that lead's own session sent it */
    toSession: z.literal(true).optional(),
    back: text.optional(),
    /** every alert of the Issue reads up again: recorded, and typed to no working or watching lead, since it asks for no act */
    recovered: z.literal(true).optional(),
    /** an alert of the Issue reads up again while another is still down: recorded, and typed to no lead, since it asks for no act */
    partial: z.literal(true).optional(),
    /** recorded and typed to no lead: the lead has nothing to do about it before something else tells it */
    silent: z.literal(true).optional(),
    /** the calling session: set on the request note of `issue new`, `issue note`, a session note and a Replan ask; every other note carries none */
    filer: Filer.optional(),
    /** set on a facts note (`issue new`'s first, a plan row's): the facts it carries, as data (old events carry none) */
    sheet: Sheet.optional(),
  }),
  /** Iris refused to put an owner Decision or gate to the owner as a question: recorded once per refused ask, and no state moves */
  ask_refused: z.object({
    /** the Decision or gate the refused question was about */
    checkpoint: text,
    kind: z.enum(['decision', 'gate']),
    /** Iris's own reason */
    reason: text,
  }),
  /**
   * the Issue's facts were amended (`issue amend`, or the steward's own key): `sheet` is the whole of them afterwards and
   * `text` the same as the lead reads it; `changed` names each key with its new text in full. The earlier text stays in
   * the log.
   */
  amended: z.object({
    text: z.string(),
    sheet: Sheet,
    changed: z.array(ChangedFact),
    /** the new free text, set only when it changed */
    body: z.string().optional(),
    /** the versions of the facts notes the sheet holds: a brief shows the sheet instead of them */
    replaces: z.array(z.number().int().min(1)),
    reason: text,
    filer: Filer.optional(),
    /** a planning commit changed the row's title: the Issue's title now */
    title: text.optional(),
    /** the facts note of what a planning commit changed, so the pass sends no lead what the Issue holds already */
    planNote: text.optional(),
    /** a plan row that gained `checkpoint: gate` while no lead had started the Issue; absent: unchanged */
    checkpoint: z.literal('gate').optional(),
  }),
  /** the lead raised a Decision and waits for its answer (stored events may name the steward, which asked once) */
  asked: z.object({ attempt, decision: checkpoint }),
  /** a Decision got its answer */
  answered: z.object({
    decision: text,
    answer: text,
    /** stored events only, from when the steward asked: the answer was a timed wait, which `kernel/backoff.ts` still counts */
    hold: z.iso.datetime({ offset: true }).optional(),
  }),
  /** the lead handed a Concept or Spec over for review and waits for the verdict */
  submitted: z.object({ attempt, artifact: checkpoint }),
  /** the owner's verdict on that artifact; `relayedBy` when his delegate recorded it on his word */
  verdict_given: z.object({
    artifact: text,
    verdict: z.enum(VERDICTS),
    relayedBy: z.literal('orchestrator').optional(),
  }),
  /** the lead needs the owner's hands, or the steward does for a stall only they can end */
  /** `from`: the lead moves its wait from its own Errand of that id to the one named (`errand raise --join`) */
  errand_raised: z.object({ attempt, errand: checkpoint, from: text.optional() }),
  /**
   * the owner did the errand, or something ended its wait without his hands: the screen turned it away (`turnedAway`: why;
   * with `awaits` the Issue then waits on that pull request's review), or a pass found its check no longer needed
   * (`resolved`: what the check said), or the factory ran its command through a fixed MacBook verb (`ran`: the verb and its output)
   */
  errand_done: z.object({
    errand: text,
    turnedAway: text.optional(),
    resolved: text.optional(),
    /** the factory ran it through a fixed MacBook verb, no dialog: the verb and what it printed */
    ran: text.optional(),
    /** the owner answered it instead of doing it: the sentence the lead reads, with his words */
    answered: text.optional(),
    awaits: z.object({ review: text }).optional(),
  }),
  /** the owner pauses a started Issue: a wait that only his word, or `until`, ends (`docs/language.md`, Wait) */
  // `stops`: the stop key is pressed for this pause, so the lead is told nothing until it ends
  paused: z.object({
    reason: text,
    until: z.iso.datetime({ offset: true }).optional(),
    stops: z.literal(true).optional(),
  }),
  /** the Errand was turned back (the event's actor says by whom): not done, and `note` says what to do instead */
  errand_turned_back: z.object({ errand: text, note: text }),
  /** the lead waits until a time, until other Issues close, or on the review of its pull request (the steward defers a holder behind a queued Issue that needs its claim) */
  deferred: z.union([
    // `reason` is the lead's own words for the wait (`issue defer --reason`); `asked` the later time an `until` was cut from
    z.object({
      attempt,
      until: z.iso.datetime({ offset: true }),
      asked: z.iso.datetime({ offset: true }).optional(),
      /** `issue defer --dated`: `until` was held to the dated cap, not the 24 hour one, so a repeat of the same `asked` under the other cap is a new wait */
      dated: z.literal(true).optional(),
      reason: text.optional(),
    }),
    // `why` is the steward's: it defers a holder behind the Issue that waits for the claim the holder keeps
    z
      .object({
        attempt,
        after: z.array(issueRef).max(MAX_AFTER_IDS),
        /** `issue defer --gate`: `release:<package>@<range>` or `pr:<ref>`; the wait ends once these have passed too */
        gates: z.array(text).min(1).max(MAX_DEFER_GATES).optional(),
        why: text.optional(),
        reason: text.optional(),
        /** the factory's only: a wait that moved off a superseded Issue (`from`) to the one that replaces it */
        replaced: z.object({ from: issueRef, by: issueRef }).optional(),
      })
      .refine((payload) => payload.after.length > 0 || payload.gates !== undefined, 'name an Issue or a gate'),
    // a pull request or merge request, named by its URL or `#<number>`; the review poll wakes the wait
    z.object({ attempt, review: text, reason: text.optional() }),
  ]),
  /** a machine cause stopped the work: the steward's to end */
  stalled: z.object({
    attempt,
    cause: z.enum(['wall', 'unreported', 'blocked']),
    detail: text,
    /** the lead said the work is beyond its seat (`issue block --out-of-depth`): a light lead is moved up at once */
    depth: z.literal(true).optional(),
  }),
  /** a light lead struggled (`domains/leads/light.ts`): its attempt ends and the Issue queues again for the lead row */
  moved_up: z.object({
    attempt,
    why: text,
    /** the role table's row the next lead starts on when it is not the lead row (`strong`, for a filed lead-row seat that asked for the move-up) */
    to: z.string().optional(),
    /** the leaving lead's own handover: the `--reason` of an out-of-depth block on the lead row's step */
    handover: text.optional(),
    /** the factory asked the leaving lead for its handover (the lead row's step, a sign other than an out-of-depth block): the finalize waits for the answer */
    ask: z.literal(1).optional(),
  }),
  /**
   * `factory land` reached the merge window: the lead's attempt ends and a session on the light row lands it, once per
   * Issue. `back`: that session could not land, and the Issue queues for the seat that built it.
   */
  handed_over: z.object({
    attempt,
    why: text,
    back: z.literal(true).optional(),
    /** the factory asked the leaving lead for its handover: the finalize waits for the answer */
    ask: z.literal(1).optional(),
    /** `back`: the light session's own handover, the `--reason` of its block */
    handover: text.optional(),
  }),
  /** a wait ended without a person; `since` names the wait */
  /** `message`: a chat's agent ends a pause on a later message of the owner, which the server has checked */
  woken: z.object({
    since: z.number().int().min(1),
    detail: text,
    message: z.number().int().positive().optional(),
  }),
  /** the lead landed and deployed: the watch begins */
  shipped: z.object({
    attempt,
    /** the choices the lead took, as it stated them (`<choice>. Revert: <how>`); absent on a ship that stated none */
    decided: z.array(z.string().min(1).max(500)).max(20).optional(),
    /** the ideas the lead stated (`<idea>. Why: <evidence>`) */
    idea: z.array(z.string().min(1).max(500)).max(20).optional(),
    /** the figures a measurement row's lead stated */
    measured: Measured.optional(),
    ...storedCause,
    /** one sentence of what there is now; absent: the ship said none */
    result: z.string().min(1).max(RESULT_MAX).optional(),
    /** the address to look at the change, where it runs, and whether the lead tried it in use or only tested it */
    look: z.string().max(2000).optional(),
    live: z.string().min(1).max(500).optional(),
    tried: z.enum(['live', 'tested']).optional(),
    /** who can see the change, the widest that applies; absent: not said */
    seenBy: z.enum(SEEN_BY).optional(),
    /** set where the code knew it and the lead said nothing */
    seenByFrom: z.literal('code').optional(),
    /** the stored name of the lead's picture, `<sha256>.<type>` under the data directory's `ships/` */
    picture: z.string().max(100).optional(),
    /** why the lead says there is no picture of a change to the project's `views` */
    noPicture: z.string().max(300).optional(),
    /** the change landed and is not live yet: its project releases on a cadence, so the Issue waits for that release */
    release: z
      .object({
        commit: text,
        urgent: z.enum(RELEASE_URGENCIES).optional(),
        /** the name of the project that releases it: the Issue's own `repo` may be a path, or another repo */
        repo: text,
        /** it waits for the one full test run of its plan, not for a release */
        tests: z.literal(true).optional(),
      })
      .optional(),
  }),
  /** the live version holds the change of an Issue that waited for its release: the watch its ship counted begins */
  released: z.object({ watch: z.number().int().min(1), live: text }),
  /** verify ended the watch green */
  watch_passed: z.object({ watch: z.number().int().min(1) }),
  /** the change broke something: the watch it broke in, or none for a signal that speaks for the Issue as it is */
  regressed: z.object({ watch: z.number().int().min(1).nullable(), detail: text }),
  /** a closed Issue opens again: its own verb, the only way out of `closed` */
  reopened: z.object({ reason: text }),
  /** the owner's stop, or the filer's withdrawal (`by`: the signal source that filed it, set only then) */
  cancelled: z.object({
    reason: text,
    by: text.optional(),
    filer: Filer.optional(),
    /** the work shipped outside the factory: the outcome stays `cancelled`, but a plan row that needs it shipped is released */
    shippedElsewhere: z.literal(true).optional(),
  }),
  /** ended without a watch: done or dropped by its lead, or healed before one started */
  closed: z.object({
    attempt: attempt.nullable(),
    outcome: z.enum(ISSUE_OUTCOMES).extract(['done', 'dropped', 'healed']),
    reason: text,
    measured: Measured.optional(),
    ...storedCause,
  }),
} as const

export type EventKind = keyof typeof PAYLOADS
export const EVENT_KINDS = Object.keys(PAYLOADS) as EventKind[]
export type Payload<K extends EventKind> = z.infer<(typeof PAYLOADS)[K]>

/** An event as the machine reads it. */
export interface IssueEvent<K extends EventKind = EventKind> {
  kind: K
  payload: Payload<K>
  actor: Actor
}

/** Any event, narrowed by its kind. */
export type AnyIssueEvent = { [K in EventKind]: IssueEvent<K> }[EventKind]

/**
 * What a team member's verbs write (the charters of row tm-actors): filing, notes, amends, seats, a duplicate's cancel, an Errand
 * turned back, joined to another (`errand_raised` off the first one) and one closed on evidence. Withheld, because they harm when agents race: waking a lead, a pause, an answer and a
 * verdict. The queue switch and the drain are no Issue events: their route holds them (`api/policy.ts`).
 */
const MEMBERS: readonly Actor[] = MEMBER_NAMES.map(memberActor)

/** Who may send each event; anyone else is refused. The owner is never the only way out of a machine wait. */
/** The events a planning commit (`plan:<commit>`) may send beside its factory acts. */
export const PLAN_SENDS: readonly EventKind[] = ['seated', 'amended', 'named']

/** The events the agent of a chat (`thread:<number>`) may send: what files and steers work, never an answer or a verdict. */
export const THREAD_SENDS: readonly EventKind[] = [
  'filed',
  'noted',
  'amended',
  'named',
  'seated',
  'cancelled',
  'paused',
  'woken',
  'errand_done',
  'errand_turned_back',
]

export const SENDERS: { [K in EventKind]: readonly Actor[] } = {
  filed: ['factory', 'owner', 'orchestrator', 'owner:hermes', PRODUCTION_ANALYST, ...MEMBERS],
  settled: ['factory'],
  admitted: ['factory'],
  lead_started: ['factory'],
  lead_gone: ['factory'],
  moved_host: ['factory', 'lead'],
  seated: ['owner', 'orchestrator', 'owner:hermes', 'plan-steward', ...MEMBERS],
  named: ['owner', 'orchestrator', 'owner:hermes', 'factory', 'plan-steward', ...MEMBERS],
  noted: ['owner', 'orchestrator', 'owner:hermes', 'factory', 'steward', 'judge', 'plan-steward', ...MEMBERS],
  amended: ['owner', 'orchestrator', 'owner:hermes', 'factory', 'steward', 'plan-steward', ...MEMBERS],
  ask_refused: ['factory'],
  asked: ['lead'],
  answered: ['owner', 'orchestrator', 'owner:hermes', 'judge', 'factory'],
  submitted: ['lead'],
  verdict_given: ['owner', 'orchestrator', 'factory'],
  // beside its lead and the steward, a join of two Errands (`app/errand-join.ts`) moves a wait from one to the other
  errand_raised: ['lead', 'steward', 'owner', 'orchestrator', ...MEMBERS],
  errand_done: ['owner', 'orchestrator', 'judge', 'factory', ...MEMBERS],
  errand_turned_back: ['owner', 'orchestrator', 'owner:hermes', ...MEMBERS],
  paused: ['owner', 'orchestrator', 'owner:hermes'],
  // the factory only moves a dependency wait off a superseded Issue
  deferred: ['lead', 'steward', 'factory'],
  stalled: ['lead', 'factory'],
  moved_up: ['factory'],
  handed_over: ['factory'],
  woken: ['factory', 'steward', 'owner', 'orchestrator', 'owner:hermes'],
  shipped: ['lead'],
  released: ['factory'],
  watch_passed: ['factory'],
  regressed: ['factory'],
  reopened: ['owner', 'orchestrator', 'owner:hermes', 'factory'],
  cancelled: ['owner', 'orchestrator', 'owner:hermes', 'factory', ...MEMBERS],
  closed: ['lead', 'factory', 'steward', 'plan-steward'],
}

const isKind = (kind: string): kind is EventKind => Object.hasOwn(PAYLOADS, kind)

/** An event from outside (a request, a stored row): its kind known and its payload as the schema has it. */
export function parseIssueEvent(raw: { kind: string; payload: unknown; actor: Actor }): AnyIssueEvent | string {
  if (!isKind(raw.kind)) return `unknown event kind ${raw.kind}`
  const parsed = PAYLOADS[raw.kind].safeParse(raw.payload)
  if (!parsed.success)
    return `${raw.kind}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'payload'} ${i.message}`).join('; ')}`
  return { kind: raw.kind, payload: parsed.data, actor: raw.actor } as AnyIssueEvent
}
