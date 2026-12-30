import * as z from 'zod'
import { IssueRefInput, MAX_AFTER_IDS } from './issues.ts'
import { EVENT_KINDS } from './spool.ts'
import { isStorable } from './storable.ts'
import { Measured } from './measurement.ts'
import { causeFields } from './cause.ts'
import { ResolvedSeat } from './seat.ts'
import { ISSUE_OUTCOMES } from './vocab.ts'

/** The hook's line as the socket takes it (`POST /events`): the spool's shape, checked with zod on the server side only. */
export const HookEventBody = z
  .object({
    key: z.string().min(1).max(256),
    session: z.string().min(1).max(256),
    kind: z.enum(EVENT_KINDS),
    at: z.iso.datetime({ offset: true }),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(isStorable, 'a NUL or a lone surrogate cannot be stored')
  .meta({ id: 'HookEventBody' })
export type HookEventBody = z.infer<typeof HookEventBody>

/** `recorded: false` is a line the server had already (a replay) or one that is no lead's. */
export const HookEventAnswer = z
  .object({ recorded: z.boolean(), reacted: z.string().nullable() })
  .meta({ id: 'HookEventAnswer' })
export type HookEventAnswer = z.infer<typeof HookEventAnswer>

/** What the Stop hook sends the socket before it records the stop (`POST /sessions/:id/stop-check`). */
export const StopCheckBody = z
  .object({
    stopHookActive: z.boolean(),
    backgroundTasks: z.boolean(),
    /** the closing text of a turn, sent by the agent of a chat only */
    closingText: z.string().max(16_000).refine(isStorable, 'holds a NUL or a lone surrogate').optional(),
    /** of a chat agent's turn a background task's end started: when the last line was typed to the agent */
    wokenSince: z.iso.datetime().optional(),
    /** of the same turn: when the task's end started it */
    wokenAt: z.iso.datetime().optional(),
  })
  .meta({ id: 'StopCheckBody' })
export type StopCheckBody = z.infer<typeof StopCheckBody>

export const StopCheck = z.object({ sendBack: z.boolean(), message: z.string().nullable() }).meta({ id: 'StopCheck' })
export type StopCheck = z.infer<typeof StopCheck>

const Call = z.string().trim().min(1).max(128).optional()
const Reason = z.string().trim().min(1).max(4_000)

/** The lead's verbs. Each names the attempt it speaks for: a verb of an earlier attempt is refused. `call` makes a repeated call one event. */
export const CloseBody = z
  .object({
    attempt: z.number().int().min(1),
    outcome: z.enum(ISSUE_OUTCOMES).extract(['done', 'dropped']),
    reason: Reason,
    measured: Measured.optional(),
    ...causeFields,
    call: Call,
  })
  .meta({ id: 'CloseBody' })
export type CloseBody = z.infer<typeof CloseBody>

/** The longest wait a lead's own `--until` is taken as; a later time is cut to this many hours from now, never refused. */
export const DEFER_MAX_HOURS = 24

/** The longest a `--dated` `--until` is taken as: a wait for a dated event the lead named in `--reason` (a release cooldown, a window), cut to this many days from now. */
export const DEFER_DATED_MAX_DAYS = 30

/** What the answer of a cut `issue defer --until` says. */
export const DATED_WORK_NOTICE =
  'a wait over a day is dated work: commit a plan row with not_before as docs/plan/<plan>/<key>.yaml with your change (factory plan schema; factory plan new where the repo has no plan; check with factory plan check docs/plan), ship what is built, and say what is still to be counted. An Issue that is filed and has to wait for a dated event (a release cooldown) waits with --dated --until <date> --reason "<the event>", up to 30 days.'

/** What the answer of a `--dated` `issue defer --until` says when the date is past `DEFER_DATED_MAX_DAYS`. */
export const DATED_DEFER_CUT_NOTICE =
  'a dated wait is taken as 30 days at most: ask again with the later date once it is within 30 days, or file the rest as a plan row with not_before.'

/** The most gates one `issue defer` names. */
export const MAX_DEFER_GATES = 10

/** One gate of a lead's own wait: a published release (`release:<package>@<range>`) or a pull request (`pr:<url or #number>`). */
const DeferGate = z
  .string()
  .trim()
  .max(500)
  .regex(/^(release:.+@.+|pr:(https?:\/\/\S+|#?\d+))$/, 'a gate is release:<package>@<range> or pr:<url or #number>')

export const DeferBody = z
  .object({
    attempt: z.number().int().min(1),
    until: z.iso.datetime({ offset: true }).optional(),
    after: z.array(IssueRefInput).min(1).max(MAX_AFTER_IDS).optional(),
    /** a pull request or merge request that waits on a required review by someone else: its URL or `#<number>`; the factory polls it and wakes the lead */
    review: z.string().trim().min(1).max(500).optional(),
    /** releases or pull requests to wait for; with `after`, the wait ends when both have */
    gate: z.array(DeferGate).min(1).max(MAX_DEFER_GATES).optional(),
    /** why it waits, in a sentence: shown as the wait's words */
    reason: Reason.optional(),
    /** `until` names a dated event (given in `reason`) that ends the wait: the 24 hour cap becomes `DEFER_DATED_MAX_DAYS` */
    dated: z.boolean().optional(),
    call: Call,
  })
  .refine(
    (body) => body.dated !== true || (body.until !== undefined && body.reason !== undefined),
    'dated needs until and reason: the date and the event it waits for',
  )
  .refine(
    (body) => [body.until, body.after ?? body.gate, body.review].filter((given) => given !== undefined).length === 1,
    'give exactly one of until, review, or after and gate',
  )
  .meta({ id: 'DeferBody' })
export type DeferBody = z.infer<typeof DeferBody>

export const BlockBody = z
  .object({
    attempt: z.number().int().min(1),
    reason: Reason,
    call: Call,
    /** the work is beyond the lead's seat: a light lead is moved up at once, any other lead blocks as before */
    outOfDepth: z.boolean().optional(),
    /** only a light session that was handed a landing: the Issue goes back to the seat that built it, with `reason` as the handover */
    handBack: z.boolean().optional(),
  })
  .meta({ id: 'BlockBody' })
export type BlockBody = z.infer<typeof BlockBody>

/** `factory lead to-mini`: the lead needs what only the mini has; a new lead there goes on from its work. */
export const ToMiniBody = z
  .object({ attempt: z.number().int().min(1), reason: Reason, call: Call })
  .meta({ id: 'ToMiniBody' })
export type ToMiniBody = z.infer<typeof ToMiniBody>

export const HandOverBody = z.object({ attempt: z.number().int().min(1) }).meta({ id: 'HandOverBody' })
export type HandOverBody = z.infer<typeof HandOverBody>

/** `handedOver`: a light session lands this Issue, so the caller's `factory land` stops before the merge window. */
export const HandOverAnswer = z.object({ handedOver: z.boolean(), why: z.string() }).meta({ id: 'HandOverAnswer' })
export type HandOverAnswer = z.infer<typeof HandOverAnswer>

/** What recording a lead's verb did; `refused` carries the machine's reason in `detail`. */
export const LeadVerbAnswer = z
  .object({
    result: z.enum(['applied', 'refused', 'ignored', 'replayed']),
    detail: z.string().nullable(),
    issue: z.object({
      id: z.string(),
      state: z.string(),
      waitReason: z.string().nullable(),
      outcome: z.string().nullable(),
      version: z.number().int(),
    }),
    event: z.object({ id: z.string(), key: z.string(), version: z.number().int().nullable() }),
    /** `issue defer` only: set when `until` was cut to `DEFER_MAX_HOURS` (`DATED_WORK_NOTICE`), or to `DEFER_DATED_MAX_DAYS` for a `dated` one */
    notice: z.string().optional(),
    /** `issue seat` only, as `seat` and `seatNotice` of `NewIssueAnswer` */
    seat: ResolvedSeat.optional(),
    seatNotice: z.string().optional(),
    /** `issue seat` only: the cost line of the seat (see `NewIssueAnswer`) */
    seatCost: z.string().optional(),
    /** `issue pause --now` only: what the stop key did; `still_working` when no stop was seen, the pause holds in every case */
    stop: z.enum(['stopped', 'still_working', 'no_terminal']).optional(),
    /** `issue cancel --cascade` only: the dependents it cancelled, and those a lead had started, which it left */
    cascade: z
      .object({
        cancelled: z.array(z.string()),
        refused: z.array(z.object({ issue: z.string(), state: z.string() })),
      })
      .optional(),
  })
  .meta({ id: 'LeadVerbAnswer' })
export type LeadVerbAnswer = z.infer<typeof LeadVerbAnswer>

export const SESSION_STATES = ['starting', 'working', 'idle', 'compacted', 'gone'] as const

/** One lead as the factory follows it: where it runs and the session state its hook events derive. */
export const LeadSession = z
  .object({
    issue: z.string(),
    attempt: z.number().int(),
    key: z.string(),
    terminal: z.string().nullable(),
    worktree: z.string().nullable(),
    branch: z.string(),
    state: z.enum(SESSION_STATES),
    turns: z.number().int(),
    lastEventAt: z.string().nullable(),
  })
  .meta({ id: 'LeadSession' })
export type LeadSession = z.infer<typeof LeadSession>

/** What a lead said and did last (`GET /v1/sessions/:id/live`), each list in the order it happened, the newest last. */
export const LeadLive = z
  .object({
    session: z.string(),
    issue: z.string(),
    sentences: z.array(z.object({ messageId: z.string(), text: z.string() })),
    acts: z.array(
      z.object({
        tool: z.string(),
        /** one short line of the tool's input */
        line: z.string(),
        /** the helper that did it; null: the lead itself */
        agentId: z.string().nullable(),
        failed: z.boolean(),
      }),
    ),
    /** lines of the file that could not be read */
    skipped: z.number().int(),
  })
  .meta({ id: 'LeadLive' })

/** What an agent's terminal shows at the moment of asking (`GET /v1/sessions/:id/screen`): one look, no stream. */
export const SessionScreen = z
  .object({ session: z.string(), text: z.string(), at: z.string() })
  .meta({ id: 'SessionScreen' })

/** A lead's tree against where its branch left the default branch (`GET /v1/sessions/:id/changes`): read when asked. */
export const LeadChanges = z
  .object({
    session: z.string(),
    files: z.array(
      z.object({
        path: z.string(),
        /** lines; null for a binary file and for one git does not track yet */
        added: z.number().int().nullable(),
        removed: z.number().int().nullable(),
        untracked: z.boolean(),
        /** its unified diff; null for an untracked file and where `withheld` says why */
        text: z.string().nullable(),
        withheld: z.enum(['secret', 'binary', 'cut']).nullable(),
      }),
    ),
    /** files past the most one answer names */
    more: z.number().int(),
    at: z.string(),
  })
  .meta({ id: 'LeadChanges' })
export type LeadChanges = z.infer<typeof LeadChanges>

/** The kinds of work an agent's calls come to in its story. */
export const WORK_KINDS = ['reading', 'changing', 'checking', 'reviewing', 'landing'] as const
export type WorkKind = (typeof WORK_KINDS)[number]

/** One thing of an agent's story, kept after its session ended. */
const StoryEntryView = z.object({
  /** the order of the story; `?after=` takes it */
  n: z.number().int(),
  kind: z.enum(['sentence', 'stretch', 'helper', 'compaction']),
  from: z.string(),
  to: z.string(),
  /** the sentence, or the helper's title; null for the other kinds */
  text: z.string().nullable(),
  /** a stretch's kind of work and its number of calls */
  work: z.enum(WORK_KINDS).nullable(),
  count: z.number().int(),
  /** the files or commands behind a stretch, at most 40, and whether there were more */
  names: z.array(z.string()),
  namesCut: z.boolean(),
  /** the helper that started this one; null: the agent itself */
  parent: z.string().nullable(),
})

/** What an agent said and did, a lead's or a chat's (`GET /v1/sessions/:id/story`), also after its session ended. */
export const SessionStory = z
  .object({
    session: z.string(),
    /** oldest first: those after `?after=`, or the newest */
    entries: z.array(StoryEntryView),
    /** there are more: later ones with `?after=`, earlier ones without */
    more: z.boolean(),
    /** what the agent is at; null when nothing runs and nothing was heard for ten minutes, or the session ended */
    present: z
      .object({ work: z.enum(WORK_KINDS), since: z.string(), count: z.number().int(), name: z.string() })
      .nullable(),
    lastSentence: z.object({ text: z.string(), at: z.string() }).nullable(),
    /** the helpers at work now; one that ended is an entry */
    helpers: z.array(z.object({ id: z.string(), title: z.string(), since: z.string(), parent: z.string().nullable() })),
    heardAt: z.string().nullable(),
  })
  .meta({ id: 'SessionStory' })
export type SessionStory = z.infer<typeof SessionStory>

/** What one pass of the lead tick did (the `leads` loop's summary). */
export const TickAnswer = z
  .object({
    outbox: z.object({ ran: z.number().int(), failed: z.number().int() }),
    replayed: z.number().int(),
    lost: z.number().int(),
    /** the API-error path: sessions found by their transcript, `continue`s typed, accounts marked and cleared, edge incidents recorded */
    apiErrors: z.object({
      detected: z.number().int(),
      resumed: z.number().int(),
      marked: z.number().int(),
      cleared: z.number().int(),
      edges: z.number().int(),
    }),
  })
  .meta({ id: 'TickAnswer' })
export type TickAnswer = z.infer<typeof TickAnswer>
