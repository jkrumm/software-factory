import * as z from 'zod'
import { AT_WORK_STATIONS } from './at-work.ts'
import { QueueReason, QueueStatesView } from './capacity.ts'
import { ERRAND_CARD_FIELDS, ErrandCard, ErrandExchange } from './checkpoints.ts'
import { DoThis } from './do-this.ts'
import { Headline } from './headline.ts'
import { HorizonFigures } from './horizon.ts'
import { NeedNext, NEEDS_NEXT_MAX } from './needs-next.ts'
import { Question } from './question.ts'
import { GateOption, IssueRef } from './planning.ts'
import { LeadSeat, OPEN_WHEN } from './roles.ts'
import { RunwayModel } from './runway.ts'
import { READY_CLASSES } from './roadmap.ts'
import { TEAM_END_STATES } from './team.ts'
import {
  ISSUE_KINDS,
  ISSUE_ORIGINS,
  ISSUE_OUTCOMES,
  ISSUE_SIZES,
  OPEN_ISSUE_STATES,
  type OpenIssueState,
} from './vocab.ts'
import { ThreadAsked } from './thread-asked.ts'
import { Standing, WITH_LEAD_TREND_STATES, WorkCounts } from './work-words.ts'
import { NOW_CAN_START, NowLimit } from './now.ts'
import { isQueueKind } from './reasons.ts'

/**
 * The Console's computed screens: what waits on the owner, the Issues by state, the chain, the KPIs and the friction. Each
 * is a read model over the stored facts (`GET /v1/needs|flow|chain|kpis|friction`). Titles and summaries are plain words:
 * an id is a field to link by, never display text.
 */

const at = z.string().describe('an ISO timestamp')

// -- needs ---------------------------------------------------------------------------------------------------------------

export const NEED_KINDS = ['decision', 'review', 'comment', 'gate', 'errand', 'held_signal', 'long_wait'] as const
export type NeedKind = (typeof NEED_KINDS)[number]
/** The kinds that are the owner's to act on; `counts.yours` counts their matters, not their items. */
export const YOURS_KINDS = ['decision', 'review', 'comment', 'gate', 'errand'] as const satisfies readonly NeedKind[]
/** The kinds that wait in intake, shown apart and counted apart: `counts.intake`. */
export const INTAKE_KINDS = ['held_signal', 'long_wait'] as const satisfies readonly NeedKind[]
/** The kinds of a matter of Yours: `YOURS_KINDS`, a held signal, and a chat's own question. */
export const MATTER_KINDS = [...YOURS_KINDS, 'held_signal', 'chat'] as const

export const NeedItem = z
  .strictObject({
    kind: z.enum(NEED_KINDS),
    /** the checkpoint's own id: the Decision, the artifact under review, the Errand, the quarantined signal */
    id: z.string(),
    issue: IssueRef.nullable(),
    repo: z.string().nullable(),
    /** `<project>/<plan>`: the plan of its Issue, of the oldest Issue joined to an Errand without one, or the one its asker named; null without one and for a work-repo item the caller may not read */
    plan: z.string().nullable(),
    /** the product it is about: that of its plan, else of its repo; null when nothing says, and for a work-repo item the caller may not read */
    product: z.string().nullable(),
    title: z.string(),
    /** a long wait's: the short name of its Issue; no other item's title is a change's */
    short: z.string().optional(),
    summary: z.string(),
    since: at,
    ageMs: z.number().int().min(0),
    /** waiting longer than 24 hours */
    stale: z.boolean(),
    /** when the factory takes the Decision's default, or from when a comment ask's author may take its own; null for everything that has none */
    defaultAt: at.nullable(),
    /** the Judge's reason for passing a Decision on, plain and cut; null for everything else and for a work-repo item the caller may not read */
    judge: z.string().nullable(),
    link: z.strictObject({ type: z.enum(['decision', 'artifact', 'errand', 'signal', 'issue']), id: z.string() }),
    /** the artifact under review a Decision was raised about; null for everything else */
    artifact: z.string().nullable(),
    /** where it came from, in the words of `ISSUE_ORIGINS`: a quarantined signal's own origin, else the Issue's; null when unknown */
    origin: z.string().nullable(),
    /** a quarantined signal's source in a person's word (never a tool name); a request's asker (`ask-human`); null for everything else */
    source: z.string().nullable(),
    /** a request's command to copy, and where the hands must be; null for everything else and for a work-repo item the caller may not read */
    command: z.string().nullable(),
    host: z.enum(['macbook', 'iphone', 'portal', 'any']).nullable(),
    /** a quarantined signal that is a monitor down with no route: its source in a person's word, its name and the repo the screen's note names (the one promoting it routes to); null for everything else */
    unrouted: z.strictObject({ source: z.string(), monitor: z.string(), proposal: z.string().nullable() }).nullable(),
    /** a quarantined signal's link to the thing it is about; null for everything else and for a work-repo item the caller may not read */
    sourceLink: z.string().nullable(),
    /** an Errand whose last run failed or whose check overruled a done: "tried, failed: <first error line>" or the check's note; null for everything else and for a work-repo item the caller may not read */
    tried: z.string().nullable(),
    /** what was said about an Errand on the way to him, oldest first, at most six; absent for everything else and for a work-repo item the caller may not read */
    exchange: ErrandExchange.optional(),
    /** an Errand whose pushed command waits for the MacBook's screen: "waits for the MacBook to be unlocked" (or "… to be in use"); the wait itself is never counted as a failed run, and `tried` may still say what an earlier one came to; null for everything else */
    screenWait: z.string().nullable(),
    /** an Errand's need: `secret`, `hands`, `approval` (Approve button; its command runs on the mini) or `place` (his MacBook, no secret); null for everything else */
    need: z.enum(['secret', 'hands', 'approval', 'place']).nullable(),
    /** the one thing an Errand is about, `<kind>:<id>`; absent for one that names none, for everything else and for a work-repo item the caller may not read */
    thing: z.string().optional(),
    /** an Errand other Issues wait on too (their command, check, need key or ask was the same): how many besides the one that raised it; 0 for everything else */
    joined: z.number().int().min(0),
    /** an Errand's card (minutes, why him, what if he leaves it, steps, done when, and who wrote each); absent for everything else, null while nothing is known and for a work-repo item the caller may not read */
    card: ErrandCard.nullable().optional(),
    /** the card's fields still empty; absent for everything else */
    missing: z.array(z.enum(ERRAND_CARD_FIELDS)).optional(),
    /** the Issues that joined it, oldest first (`issue_<n>`); empty for everything else */
    joinedIssues: z.array(z.string()),
    /** a long wait: why the Issue waits, when it ends and how many open Issues wait behind it; null for everything else */
    wait: z.strictObject({ reason: z.literal('timer'), until: at, held: z.number().int().min(1) }).nullable(),
    /**
     * What the item's Issue holds: the open Issues and the plan rows not yet filed that wait behind it, directly or through
     * others (the chain's open edges); empty for an item with no Issue. `wentAhead` is always empty: kept for its readers.
     */
    holds: z.strictObject({
      issues: z.array(IssueRef),
      rows: z.number().int().min(0),
      wentAhead: z.strictObject({ issues: z.array(IssueRef), rows: z.number().int().min(0) }),
    }),
    /** the seat of the item's Issue's lead (`LeadSeat`); null for an item with no Issue or none known */
    seat: LeadSeat.nullable(),
    /** what he does about it, where, and the command to copy; for a work-repo item the caller may not read, only that it is read */
    doThis: DoThis,
    /** the title and summary were replaced: the item is work-repo text and the caller may not read it */
    redacted: z.boolean(),
    /** an owner gate's question, answers and default, whole (`title` and `summary` are cut); only on a `gate` item the caller may read. `defaultAt` is its date */
    gate: z
      .strictObject({
        question: z.string(),
        default: z.string().nullable(),
        /** each answer and what it does; absent for a gate whose row stated none */
        answers: z.array(GateOption.extend({ command: z.string() })).optional(),
      })
      .optional(),
  })
  .meta({ id: 'NeedItem' })
export type NeedItem = z.infer<typeof NeedItem>

/**
 * The owner's own load over the last `days` days, the two figures of the KPIs `owner_acts` and `errands_reached`: his acts
 * per 100 Issues closed done or healed, with the share of those that needed him, and the Errands that took him per day.
 */
export const OwnerLoad = z
  .strictObject({
    days: z.number().int(),
    ownerActs: z.strictObject({
      /** null when no Issue closed done or healed */
      per100: z.number().nullable(),
      acts: z.number().int(),
      shipped: z.number().int(),
      /** null under three shipped Issues */
      neededHim: z.number().nullable(),
    }),
    errandsReached: z.strictObject({ perDay: z.number(), errands: z.number().int() }),
  })
  .meta({ id: 'OwnerLoad' })
export type OwnerLoad = z.infer<typeof OwnerLoad>

/** Something the owner set himself, which the factory keeps to: shown, never counted and never paged. */
export const SetByYou = z
  .strictObject({
    /**
     * `switch`: a project's queue switch that is not run; `pause`: an Issue he paused; `setting`: a server setting with an end;
     * `permission`: a standing word of his, its `title` his words and its `summary` what they cover
     */
    kind: z.enum(['switch', 'pause', 'setting', 'permission']),
    /** of a `permission`: how often it settled a question or answered an ask */
    used: z.number().int().min(0).optional(),
    /** `switch:<project>` (`switch:` is the whole queue's), the Issue or `setting:<NAME>` */
    id: z.string(),
    /** the project of a switch (null: the whole queue) or the paused Issue's repo */
    repo: z.string().nullable(),
    issue: IssueRef.nullable(),
    /** a switch's state; null for a pause */
    state: z.literal('drain').nullable(),
    title: z.string(),
    /** a paused change only: its short name */
    short: z.string().optional(),
    /** what the switch does, or the reason of the pause */
    summary: z.string(),
    /** null for a setting: the env file says no start */
    since: at.nullable(),
    /** when a pause or a setting ends by itself, or the end a drain's setter gave it (it holds nothing once passed); null: only his word ends it */
    until: at.nullable(),
    /** how to lift it: the command and the machine; for a work-repo item the caller may not read, only that it is read */
    doThis: DoThis,
    /** the title and summary were replaced: work-repo text the caller may not read */
    redacted: z.boolean(),
  })
  .meta({ id: 'SetByYou' })
export type SetByYou = z.infer<typeof SetByYou>

/** A default the factory took for the owner on an owner gate of an open Issue: listed so the owner can overrule it (`factory gate answer`). */
export const NeedDefaulted = z
  .strictObject({
    /** `gate_<n>` */
    id: z.string(),
    issue: IssueRef,
    repo: z.string(),
    question: z.string(),
    answer: z.string(),
    at,
    redacted: z.boolean(),
  })
  .meta({ id: 'NeedDefaulted' })
export type NeedDefaulted = z.infer<typeof NeedDefaulted>

/** `read needs ?product`: one product's items and counts. */
export const NeedsQuery = z.object({ product: z.string().min(1).max(200).optional() })

export const NeedsModel = z
  .strictObject({
    at,
    /** open owner gates are items of kind `gate`, oldest first; the defaults taken are here, newest first, never counted */
    defaulted: z.array(NeedDefaulted).optional(),
    load: OwnerLoad,
    /** within a kind, the item that holds the most first (`holds`: Issues and plan rows), then newest, except owner gates, oldest first; kinds in the order of `counts` */
    items: z.array(NeedItem),
    counts: z.strictObject({
      decision: z.number().int(),
      review: z.number().int(),
      comment: z.number().int(),
      gate: z.number().int(),
      errand: z.number().int(),
      held_signal: z.number().int(),
      long_wait: z.number().int(),
      /** `YOURS_KINDS` together: the one number every surface shows. An old item stays counted */
      yours: z.number().int(),
      /** `INTAKE_KINDS` together: waiting in intake, not in `yours` */
      intake: z.number().int(),
    }),
    /** the switches that are not run and the Issues he paused, oldest first within each */
    setByYou: z.array(SetByYou),
    /**
     * What is next for him: his acts and the holds he set that hold something, by rows plus Issues held (ties: errand,
     * decision, review, switch, pause, then the oldest), then one line for the product that runs dry first
     */
    next: z.array(NeedNext).max(NEEDS_NEXT_MAX),
  })
  .meta({ id: 'NeedsModel' })
export type NeedsModel = z.infer<typeof NeedsModel>

// -- yours ---------------------------------------------------------------------------------------------------------------

/** Where he does a matter: in the Console or a web page (`here`), at the MacBook, or with a device in hand. */
export const YOURS_GROUPS = ['here', 'macbook', 'hands'] as const
export type YoursGroup = (typeof YOURS_GROUPS)[number]

/** One thing of his: an item of `MATTER_KINDS`, or several open Errands with the same need and thing. */
export const Matter = z
  .strictObject({
    /** the id of its oldest item; `ids` lists every one */
    id: z.string(),
    ids: z.array(z.string()).min(1),
    kind: z.enum(MATTER_KINDS),
    /** of a chat's question: the chat it is asked in */
    thread: z.number().int().optional(),
    /** of a held signal and a chat's question: the words themselves, plain and cut */
    text: z.string().optional(),
    /** what to do, verb first */
    act: z.string(),
    product: z.string().nullable(),
    /** null when nobody said: counted in `head.unknown` */
    minutes: z.number().int().min(0).nullable(),
    group: z.enum(YOURS_GROUPS),
    /** where, in words */
    place: z.string(),
    whyYou: z.string().nullable(),
    ifYouLeave: z.string().nullable(),
    /** when it was first asked */
    asked: at,
    /** what an Errand needs from him (`NeedItem.need`); null for every other kind */
    need: z.enum(['secret', 'hands', 'approval', 'place']).nullable(),
    /** the command he copies; null where there is none */
    command: z.string().nullable(),
    /** what was said on the way to him, oldest first; the words of a machine are left out */
    said: ErrandExchange,
    /** the steps a card wrote, in the raiser's words or the screen's */
    steps: z.array(z.string()),
    /** the screen wrote the steps: he is told they were written for him */
    stepsWritten: z.boolean(),
    /** of a Decision: what an answer "from now on" would cover, in words; absent where none is taken (a work project) */
    covers: z.string().optional(),
    /** how he sees it is done, in words; null when nobody said */
    doneMeans: z.string().nullable(),
    /** which command can end it by itself */
    checks: z.enum(['doneWhen', 'check', 'none']),
    /** when something happens without him, and what (`atEnd`); both null when nothing does */
    endsAt: at.nullable(),
    atEnd: z.string().nullable(),
    holds: z.strictObject({ issues: z.array(IssueRef), rows: z.number().int().min(0) }),
    /** the Issues this matter is about (its items' own and those joined to them); `holds.issues` waits behind these */
    about: z.array(IssueRef),
    /** of a chat's question: what it asks, with the answers its card gives */
    chatAsk: ThreadAsked.optional(),
    /** of a Decision: the question as the chat and the change show it */
    question: Question.optional(),
  })
  .meta({ id: 'Matter' })
export type Matter = z.infer<typeof Matter>

export const YoursModel = z
  .strictObject({
    asOf: at,
    /** the desk loop's last pass, when it is older than 30 minutes and a matter has a check: the list may hold what is done; else null */
    blindSince: at.nullable(),
    head: z.strictObject({
      count: z.number().int().min(0),
      /** the sum of the known minutes */
      minutes: z.number().int().min(0),
      /** matters without a time */
      unknown: z.number().int().min(0),
      /** the matter that ends first; null when none has an end */
      next: z.strictObject({ id: z.string(), act: z.string(), endsAt: at }).nullable(),
      /** the one sentence every screen prints: none counts for itself */
      sentence: z.string(),
    }),
    /** by group (`YOURS_GROUPS`); within one, what ends first, then what holds most, then the oldest */
    matters: z.array(Matter),
    /** what he put off (`matter later`): out of the count and the minutes until its time, or until the sign */
    later: z.array(
      Matter.extend({
        until: z.iso.datetime({ offset: true }).nullable(),
        sign: z.literal('macbook').nullable(),
        words: z.string().nullable(),
      }).meta({ id: 'LaterMatter' }),
    ),
  })
  .meta({ id: 'YoursModel' })
export type YoursModel = z.infer<typeof YoursModel>

// -- settled without you -------------------------------------------------------------------------------------------------

export const SETTLED_MAX_ENTRIES = 100
export const SETTLED_DEFAULT_DAYS = 7
export const SettledQuery = z.object({
  days: z
    .string()
    .regex(/^([1-9]|[12][0-9]|30)$/, 'a whole number of days, 1 to 30')
    .optional(),
})

/** What ended without his answer, by where it came from. */
export const SETTLED_KINDS = ['matter', 'decision', 'gate', 'pause', 'next', 'lent', 'chat'] as const
export type SettledKind = (typeof SETTLED_KINDS)[number]

/** How one press turns it; an entry with none is null (it was turned, its time is over, or there is no way back). */
export const SettledBack = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('change'),
      /** a Decision (`decision_…`) or a gate (`gate_…`), with the answers that are not the one that holds */
      id: z.string(),
      options: z.array(z.string()),
      /** its change is closed or watched: turning it files a new one */
      files: z.boolean(),
    }),
    z.strictObject({ kind: z.literal('reopen'), errands: z.array(z.string()) }),
    z.strictObject({ kind: z.literal('resume'), command: z.string() }),
    z.strictObject({ kind: z.literal('undo_next'), issues: z.array(IssueRef).min(1) }),
    /** `say` is the sentence the press sends into the chat that did it */
    z.strictObject({ kind: z.literal('stop'), plan: z.string() }),
    z.strictObject({ kind: z.literal('say'), thread: z.number().int() }),
  ])
  .meta({ id: 'SettledBack' })
export type SettledBack = z.infer<typeof SettledBack>

export const SettledEntry = z
  .strictObject({
    /** the record it is made from (an Errand, a Decision, a gate, a pause, an act) */
    id: z.string(),
    kind: z.enum(SETTLED_KINDS),
    product: z.string().nullable(),
    plan: z.string().nullable(),
    issue: IssueRef.nullable(),
    at,
    /** what ended, made in code from the record */
    words: z.string(),
    /** what was taken, as the line under `words`; null where the proof or who ended it stands there */
    taken: z.string().nullable(),
    /** the check's or the closer's own sentence, at most 200 characters; null when none was said */
    proof: z.string().nullable(),
    /** who ended it */
    by: z.string(),
    /** since when the thing `proof` names holds (a limit), else null */
    since: at.nullable(),
    back: SettledBack.nullable(),
    /**
     * by who notices the change: true where only agents or nobody do (a lent place, or the ship of every Issue it is
     * about says so); false where he, others or a library's users notice it or nobody has said, so he may see it differently
     */
    technical: z.boolean(),
  })
  .meta({ id: 'SettledEntry' })
export type SettledEntry = z.infer<typeof SettledEntry>

/** Who settled it: the proposed answer, his standing word, an agent, a check or the factory's own cure or lending. */
export const ANSWERERS = ['answer', 'word', 'agent', 'check', 'factory'] as const
export type Answerer = (typeof ANSWERERS)[number]

export const SettledModel = z
  .strictObject({
    asOf: at,
    days: z.number().int(),
    entries: z.array(SettledEntry),
    /** every one of the days, also those past the cap of `entries`: when and by whom */
    tally: z.array(z.strictObject({ at, by: z.enum(ANSWERERS) })),
    /** older entries past the cap of ${SETTLED_MAX_ENTRIES} */
    omitted: z.number().int().min(0),
  })
  .meta({ id: 'SettledModel' })
export type SettledModel = z.infer<typeof SettledModel>

// -- flow ----------------------------------------------------------------------------------------------------------------

/** One entry of `schema` per open state, keyed by `OPEN_ISSUE_STATES`: a new state is a new key everywhere it is counted. */
const perOpenState = <T extends z.ZodType>(schema: T) =>
  z.strictObject(Object.fromEntries(OPEN_ISSUE_STATES.map((state) => [state, schema])) as Record<OpenIssueState, T>)

export const FlowIssue = z
  .strictObject({
    id: IssueRef,
    repo: z.string(),
    title: z.string(),
    short: z.string(),
    /** where it came from: a shape, so a work repo's Issue shows it too */
    origin: z.enum(ISSUE_ORIGINS),
    /** the settled kind, else the filed one: a shape, so a work repo's Issue shows it too */
    kind: z.enum(ISSUE_KINDS),
    /** when it entered the state it is in */
    since: at,
    /** the wait of a `waiting` Issue */
    waitReason: z.string().nullable(),
    /** why a queued Issue stays queued; null: nothing keeps it out, or it is not queued */
    queue: QueueReason.nullable(),
    /** the first reason that holds it, as every count of waiting Issues names it; absent: none, or the same as `queue`'s */
    hold: z.string().optional(),
    /** the seat of its lead (`LeadSeat`); null when none is known */
    seat: LeadSeat.nullable(),
    /** an incident whose alerts are all up again: it stops no line; absent otherwise */
    recovered: z.literal(true).optional(),
  })
  .meta({ id: 'FlowIssue' })
export type FlowIssue = z.infer<typeof FlowIssue>

export const FlowColumn = z
  .strictObject({ count: z.number().int(), issues: z.array(FlowIssue) })
  .meta({ id: 'FlowColumn' })
export type FlowColumn = z.infer<typeof FlowColumn>

export const FlowClosed = z
  .strictObject({
    id: IssueRef,
    repo: z.string(),
    title: z.string(),
    short: z.string(),
    origin: z.enum(ISSUE_ORIGINS),
    kind: z.enum(ISSUE_KINDS),
    outcome: z.enum(ISSUE_OUTCOMES),
    closedAt: at,
    /** the seat its last lead ran on; null when it never had one */
    seat: LeadSeat.nullable(),
  })
  .meta({ id: 'FlowClosed' })

export const FlowProject = z
  .strictObject({
    repo: z.string(),
    /** every open Issue of the repo */
    open: z.number().int(),
    /** the three counts with their reasons: they add up to `open` */
    work: WorkCounts,
  })
  .meta({ id: 'FlowProject' })

const flowStateCounts = z.array(z.number().int()).length(8)

export const FlowTrend = z
  .strictObject({
    /** 8 samples, oldest first, 24 h apart, the last one is `at` of the model */
    at: z.array(at).length(8),
    /** per state, how many Issues were in it at each sample */
    states: perOpenState(flowStateCounts),
    /** Issues closed done or healed in each daily window (at[i], at[i+1]], oldest first */
    shipped: z.array(z.number().int()).length(7),
    /** the same count over the 7 days before at[0] */
    shippedBefore: z.number().int(),
    /** Issues closed done or healed in each hour window (at - (168 - i) h, at - (167 - i) h], oldest first: the last 7 days by the hour */
    shippedHourly: z.array(z.number().int()).length(168),
    /** the same per day window (at - (30 - i) d, at - (29 - i) d], oldest first: the last 30 days by the day */
    shippedDaily30: z.array(z.number().int()).length(30),
  })
  .meta({ id: 'FlowTrend' })

/** Where work comes in from (`GET /v1/flow-map`), in the order a page lists them. */
export const FLOW_SOURCES = ['chats', 'plans', 'alerts', 'upkeep', 'marks', 'agents', 'other'] as const
export type FlowSourceKey = (typeof FLOW_SOURCES)[number]
export const FLOW_MAP_WINDOWS = ['24h', '7d'] as const
export type FlowMapWindow = (typeof FLOW_MAP_WINDOWS)[number]
/** The stations of a change, from queued to proving; those between are `AT_WORK_STATIONS` in their order. */
export const FLOW_MAP_STATIONS = ['can_start', 'cannot_yet', ...AT_WORK_STATIONS, 'live', 'proving'] as const
export type FlowMapStationKey = (typeof FLOW_MAP_STATIONS)[number]

const count = z.number().int().min(0)

export const FlowMapQuery = z.object({ window: z.enum(FLOW_MAP_WINDOWS).optional() })

export const FlowMapModel = z
  .strictObject({
    at,
    window: z.enum(FLOW_MAP_WINDOWS),
    /** what came in during the window; each row's `came` is `became` + `without` + `waiting`, and the rows add up to `cameIn` */
    cameIn: count,
    sources: z.array(
      z.strictObject({
        source: z.enum(FLOW_SOURCES),
        name: z.string(),
        came: count,
        /** it has an Issue, or joined one, that is not closed without a lead */
        became: count,
        /** dismissed, or its Issue closed before any lead started */
        without: count,
        /** not decided yet */
        waiting: count,
      }),
    ),
    stations: z.array(
      z.strictObject({
        station: z.enum(FLOW_MAP_STATIONS),
        /** null: it could not be read (the queue's reasons); for `live`, what shipped in the window */
        count: count.nullable(),
        longestMinutes: z.number().min(0).nullable(),
        usualMinutes: z.number().min(0).nullable(),
        /** the minutes nine of ten finished changes' longest stay there stayed under; absent under ten */
        stayMinutes: z.number().min(0).optional(),
        /** how many there are stuck (`NOW_WORDS.stuck`) */
        over: count.optional(),
      }),
    ),
    /** the station with the most stuck changes, when three or more are; else null */
    jam: z.enum(FLOW_MAP_STATIONS).nullable(),
    /** the last 50 steps from one station to the next, oldest first, a change's run of checks as one; a work repo's are not among them */
    moves: z.array(
      z.strictObject({
        issue: z.string(),
        product: z.string(),
        at: z.string(),
        from: z.string(),
        to: z.string(),
        /** the change's short name; null: it names a work repo */
        name: z.string().nullable(),
        /** how long it was at `from`; null: the record does not say when it came there */
        minutes: z.number().min(0).nullable(),
        /** why it went back; null: the step goes on, or the record says no reason (or the reason names a work repo) */
        why: z.string().nullable(),
        /** a run of moves between building and checking, as its newest one: its checks and the minutes it covers */
        checked: z.strictObject({ count: z.number().int().min(1), minutes: z.number().min(0) }).optional(),
      }),
    ),
    /** what came back in the window */
    back: z.strictObject({
      redLandings: count,
      regressions: count,
      /** the factory's own deploys that restarted, failed and were put back; null: the deploy log could not be read */
      rollbacks: count.nullable(),
      /** bug and incident Issues filed */
      repairs: count,
    }),
    standing: z.array(
      z.strictObject({
        id: z.string(),
        kind: z.enum(['member', 'loop']),
        name: z.string(),
        does: z.string(),
        /** the station or source it acts on; null where its charter names none */
        actsOn: z.string().nullable(),
        state: z.enum(['awake', 'asleep', 'paused', 'off']),
        reason: z.string().nullable(),
        /** null before the first; `text` null where the loop said nothing since its start, or names a work repo */
        lastLine: z.strictObject({ at: z.string(), text: z.string().nullable() }).nullable(),
        /** null: it is woken by events, or it is off */
        nextAt: z.string().nullable(),
        acts: count,
      }),
    ),
  })
  .meta({ id: 'FlowMapModel' })
export type FlowMapModel = z.infer<typeof FlowMapModel>

/** What a count of the flow map opens: all that came in, one source of it, or one kind of what came back. */
export const FLOW_LISTS = [
  'all',
  ...FLOW_SOURCES,
  'red_landings',
  'regressions',
  'rollbacks',
  'repairs',
] as const satisfies readonly string[]
export type FlowListKey = (typeof FLOW_LISTS)[number]
export const FLOW_LIST_MOST = 200

/** The list behind one count of the flow map (`GET /v1/flow-map/list/:of`), newest first. */
export const FlowListModel = z
  .strictObject({
    at,
    window: z.enum(FLOW_MAP_WINDOWS),
    of: z.enum(FLOW_LISTS),
    /** the count of the map; null: the deploy log could not be read */
    total: count.nullable(),
    /** of a work repo or of no known product: in the count alone */
    otherWork: count,
    /** at most `FLOW_LIST_MOST` */
    entries: z.array(
      z.strictObject({
        at: z.string(),
        title: z.string(),
        short: z.string(),
        issue: z.string().nullable(),
        product: z.string().nullable(),
        /** what came in: whether it led to work; null for what came back */
        fate: z.enum(['became', 'without', 'waiting']).nullable(),
      }),
    ),
  })
  .meta({ id: 'FlowListModel' })
export type FlowListModel = z.infer<typeof FlowListModel>

/** One standing agent from near (`GET /v1/flow-map/standing/:id`). */
export const StandingAgentModel = z
  .strictObject({
    at,
    id: z.string(),
    /** a member's closed shifts, newest first; a loop keeps its last pass alone. `text` null: no line, or it names a work repo */
    shifts: z.array(z.strictObject({ at: z.string(), text: z.string().nullable() })),
    /** the member's charter as Markdown, without its title; null for a loop, which has none */
    charter: z.string().nullable(),
  })
  .meta({ id: 'StandingAgentModel' })
export type StandingAgentModel = z.infer<typeof StandingAgentModel>

export const FlowModel = z
  .strictObject({
    at,
    states: perOpenState(FlowColumn),
    /** closed in the last 24 hours, newest first */
    closedRecently: z.array(FlowClosed),
    perProject: z.array(FlowProject),
    /** every open Issue by the three counts with their reasons: the strip's and the Herdr bar's figures */
    work: WorkCounts,
    queueStates: QueueStatesView,
    /** the last 7 days in daily samples; counts only */
    trend: FlowTrend,
  })
  .meta({ id: 'FlowModel' })
export type FlowModel = z.infer<typeof FlowModel>

/**
 * The windows and buckets of the flow trend: 24 hours by the hour or by 20 minutes, 7 days by the hour or by 3 hours, 30 days by
 * the day or by 3 hours. The Pulse's activity chart reads 24 hours by the hour, 7 days in 3 hours and 30 days by the day.
 */
export const FLOW_TREND_RANGES = [
  { window: '24h', bucket: 'hour' },
  { window: '24h', bucket: '20m' },
  { window: '7d', bucket: 'hour' },
  { window: '7d', bucket: '3h' },
  { window: '30d', bucket: 'day' },
  { window: '30d', bucket: '3h' },
] as const
export const FLOW_TREND_WINDOWS = ['24h', '7d', '30d'] as const
export const FLOW_TREND_BUCKETS = ['20m', 'hour', '3h', 'day'] as const
/** The default window of the trend: 7 days. */
export const FLOW_TREND_DEFAULT_WINDOW = '7d' as const

/** The one bucket a window is plotted by: 30 days by the day, anything shorter by the hour. */
export const flowTrendBucketOf = (window: (typeof FLOW_TREND_WINDOWS)[number]): (typeof FLOW_TREND_BUCKETS)[number] =>
  window === '30d' ? 'day' : 'hour'

/** What one count did inside one bucket: the most Issues at any instant, and the time-weighted mean. */
export const FlowTrendPoint = z
  .strictObject({ peak: z.number().int().min(0), avg: z.number().min(0) })
  .meta({ id: 'FlowTrendPoint' })

/**
 * The three counts per bucket, computed from the applied events (never from samples): the peak is the most Issues in
 * the count at any instant of the bucket, the average its mean over the time the bucket covers. Buckets sit on UTC
 * hours or days, oldest first; the last one ends at `at` and may be partial.
 */
export const FlowTrendSeries = z
  .strictObject({
    at,
    window: z.enum(FLOW_TREND_WINDOWS),
    bucket: z.enum(FLOW_TREND_BUCKETS),
    buckets: z.array(
      z.strictObject({
        /** the start of the bucket */
        at,
        running: FlowTrendPoint,
        notStarted: FlowTrendPoint,
        checking: FlowTrendPoint,
        /** a lead has it, running or waiting: the three counts' second, beside Queued and Checking */
        inWork: FlowTrendPoint,
        /** a lead has it and it waits (At work without Running): the Pulse's Waiting */
        waiting: FlowTrendPoint,
        /** a lead has it in a turn or in the watch of its ship */
        withLead: FlowTrendPoint,
        /** Queued without the Issues of a project drained now: the filed work a lead may take, the Pulse's Queued over time */
        startable: FlowTrendPoint,
        /** Issues closed done or healed inside the bucket */
        shipped: z.number().int().min(0),
      }),
    ),
  })
  .meta({ id: 'FlowTrendSeries' })
export type FlowTrendSeries = z.infer<typeof FlowTrendSeries>

/** `?window=24h|7d|30d&bucket=20m|hour|3h|day`: both optional (default 7 days by the hour); a pair not in `FLOW_TREND_RANGES` (30 days by the hour, 7 days by the day) is refused. */
export const FlowTrendQuery = z
  .object({ window: z.enum(FLOW_TREND_WINDOWS).optional(), bucket: z.enum(FLOW_TREND_BUCKETS).optional() })
  .refine(
    (query) =>
      FLOW_TREND_RANGES.some(
        (range) =>
          range.window === (query.window ?? FLOW_TREND_DEFAULT_WINDOW) &&
          range.bucket === (query.bucket ?? flowTrendBucketOf(query.window ?? FLOW_TREND_DEFAULT_WINDOW)),
      ),
    'window and bucket: 24h by hour or 20m, 7d by hour or 3h, 30d by day or 3h',
  )
export type FlowTrendQuery = z.infer<typeof FlowTrendQuery>

// -- chain ---------------------------------------------------------------------------------------------------------------

export const ChainNode = z
  .strictObject({
    /** an Issue's id, or `row:<project>:<key>` for a plan row not yet filed */
    id: z.string(),
    kind: z.enum(['issue', 'row']),
    repo: z.string().nullable(),
    title: z.string(),
    short: z.string(),
    /** an Issue's state, or a row's: `filable` or `waiting` (stored names; a screen shows `stands` or `planned`) */
    state: z.string(),
    /** how a closed Issue ended (its stored outcome) */
    ended: z.string().optional(),
    /** a waiting Issue that waits for the owner: a wait of his, or something it asked him */
    onOwner: z.boolean().optional(),
    /** a plan row's Planned and why: `due` (to file now), `issue` (after another Issue) or `date` (not before a time); null for an Issue */
    planned: z.enum(['due', 'issue', 'date']).nullable(),
    /** an open Issue's count and reason (`reasonOf`); null for a closed Issue and for a row */
    stands: Standing.nullable().optional(),
    /** an Issue's settled kind, else its filed one (`chore` when unknown); a row's `kind` (default `feature`) */
    issueKind: z.enum(ISSUE_KINDS),
    /** when the Issue entered the state it is in; null for a row */
    since: z.string().nullable(),
    /** the wait of a `waiting` Issue; null for a row */
    waitReason: z.string().nullable(),
    /** a row's `not_before` as a full ISO instant, past or future, or a queued Issue's date still ahead; else null */
    notBefore: z.string().nullable(),
    /** the seat of an Issue's lead (`LeadSeat`); null for a row and for an Issue with none known */
    seat: LeadSeat.nullable(),
    /** the gates of an open Issue (a release, a pull request, a date), passed or not; absent with none. A work repo's `ref` is dropped for the read token */
    gates: z.array(z.strictObject({ kind: z.string(), ref: z.string().nullable(), passed: z.boolean() })).optional(),
    /** why an unfiled folder row cannot be filed */
    rowBlock: z.enum(['invalid', 'later', 'closed']).optional(),
    /** with `paths=true`: the repo-relative file paths its facts name, at most 40; empty for a closed Issue and for work the reader may not see */
    paths: z.array(z.string()).optional(),
  })
  .meta({ id: 'ChainNode' })
export type ChainNode = z.infer<typeof ChainNode>

export const ChainEdge = z
  .strictObject({
    /** the node that runs after `to`... */
    from: z.string(),
    /** ...this one, its blocker */
    to: z.string(),
    /** the blocker has closed */
    closed: z.boolean(),
  })
  .meta({ id: 'ChainEdge' })
export type ChainEdge = z.infer<typeof ChainEdge>

export const ChainOverlap = z
  .strictObject({
    repo: z.string(),
    path: z.string(),
    /** the open nodes of the repo that name it */
    nodes: z.array(z.string()),
  })
  .meta({ id: 'ChainOverlap' })
export type ChainOverlap = z.infer<typeof ChainOverlap>

export const ChainModel = z
  .strictObject({
    at,
    nodes: z.array(ChainNode),
    edges: z.array(ChainEdge),
    /** per queued node, and per Issue whose lead waits on others, the nodes that block it right now (its gates are on the node) */
    blocking: z.record(z.string(), z.array(z.string())),
    /** with `paths=true`: per repo, each path two or more open nodes name, the most shared first */
    overlaps: z.array(ChainOverlap).optional(),
    /** with `paths=true`: the shared paths more than 5 % of a repo's open nodes name (three or more of them), kept out of `overlaps` */
    hot: z.array(ChainOverlap).optional(),
    /** with `issue`: how many connected nodes are left out over the limit of 200; absent when none are */
    hidden: z.number().int().optional(),
  })
  .meta({ id: 'ChainModel' })
export type ChainModel = z.infer<typeof ChainModel>

// -- kpis ----------------------------------------------------------------------------------------------------------------

/**
 * The KPIs: each has a target that the friction loop acts on (`THRESHOLDS.kpis` in `thresholds.ts`), or the reason it has
 * none yet. Every other figure is a part of one of them, or a figure beside one (`Kpi.beside`), or lives on the page that shows it.
 */
export const KPI_KEYS = [
  'owner_acts',
  'errands_reached',
  'first_verification_passes',
  'fix_follow_72h',
  'cycle_p50',
  'queue_wait_p90',
] as const
export type KpiKey = (typeof KPI_KEYS)[number]

export const KpiTarget = z
  .strictObject({
    kind: z.enum(['at_most', 'at_least', 'between', 'trend', 'unset']),
    min: z.number().nullable(),
    max: z.number().nullable(),
  })
  .meta({ id: 'KpiTarget' })
export type KpiTargetValue = z.infer<typeof KpiTarget>

/** The side of a KPI that is good: `watch` when no side is known and the figure is read as a trend. */
export const KPI_DIRECTIONS = ['lower', 'higher', 'watch'] as const
export type KpiDirection = (typeof KPI_DIRECTIONS)[number]

/**
 * How many consecutive windows of `days` days a Kpi's `history` holds at most, the current one last. A window that ends before the
 * counting epoch is not read, and one the epoch cuts starts at it, so the history holds fewer while the epoch is young.
 */
export const HISTORY_WINDOWS = 6

export const KpiPoint = z
  .strictObject({
    /** null when nothing was counted (`n` is 0) or the number is not measured in that window */
    value: z.number().nullable(),
    n: z.number().int(),
  })
  .meta({ id: 'KpiPoint' })

const KPI_UNITS = ['per_issue', 'per_100_issues', 'per_day', 'share', 'ms', 'usd', 'points', 'count'] as const

/**
 * The key prefix of the parts of `first_verification_passes` that say what each pass proved. They add up to the first
 * watches that passed, not to what the KPI missed: nothing that looks for a cause of a miss ranks them.
 */
export const PROOF_PART_PREFIX = 'proof:'

/** One slice of a KPI's breakdown (queued time by reason, touches by kind), or one figure read beside it; never a target. */
export const KpiPart = z
  .strictObject({
    key: z.string(),
    label: z.string(),
    value: z.number(),
    unit: z.enum(KPI_UNITS),
    /**
     * Set on a part that is a share of its own group's answers (the asks): `count` of `n`. A share of a group of two and one of
     * sixty-five do not compare, so the largest part of such a KPI is the one with the most `count`. Also on every part of
     * the first-verification passes, as its `count` of the first watches `n` (a `proof:` part: of the passed ones). Absent on a part that is the sum of others
     * (the asks by kind: its Specs are the Specs by source) and on every other KPI's parts.
     */
    count: z.number().int().optional(),
    n: z.number().int().optional(),
  })
  .meta({ id: 'KpiPart' })
export type KpiPart = z.infer<typeof KpiPart>

export const Kpi = z
  .strictObject({
    key: z.enum(KPI_KEYS),
    label: z.string(),
    /** null when nothing was counted (`n` is 0) or the number is not measured */
    value: z.number().nullable(),
    unit: z.enum(KPI_UNITS),
    /** what the value was divided by: Issues, answered Decisions, passed watches, measured Issues */
    n: z.number().int(),
    /** the numerator: the events counted (a duration's samples are `n`) */
    count: z.number().int().nullable(),
    target: KpiTarget,
    /** the side that is good; the target's kind follows it (`at_most` for lower, `at_least` for higher, a trend for watch) */
    direction: z.enum(KPI_DIRECTIONS),
    /** where the target came from, or why the KPI has none yet */
    targetSource: z.string(),
    /** false: there is no figure (it is not a zero): the factory has no data for it, or too few samples stand under it; `reason` says which */
    measured: z.boolean(),
    /** why `measured` is false, in words; null when it is true */
    reason: z.string().nullable(),
    /** exactly what was counted */
    definition: z.string(),
    /** the breakdown of the current window, largest first where it is one (empty otherwise); history keeps the headline only */
    parts: z.array(KpiPart),
    /** figures of the current window read beside this one (once KPIs of their own); each keeps its own unit and key */
    beside: z.array(KpiPart),
    /** up to `HISTORY_WINDOWS` points, oldest first, one per window of `KpiModel.windows`; the last is `value` and `n` */
    history: z.array(KpiPoint).min(1).max(HISTORY_WINDOWS),
  })
  .meta({ id: 'Kpi' })
export type Kpi = z.infer<typeof Kpi>

/**
 * The seats a lead starts on, as the seat table groups them: the light row, the open seat of each rung (`open-light`: the light
 * rule's Issues of an open project; `open-lead`: the lead row's; `open-strong`: a filed strong seat's, on the OpenCode seat),
 * the lead row, a seat the filer named.
 */
export const KPI_SEATS = ['light', 'open-light', 'open-lead', 'open-strong', 'lead', 'filed'] as const

/**
 * The Issues whose first lead started in the window, grouped by the seat that first lead ran on: an Issue counts for the
 * seat the rule started it on, so a light Issue moved up stays light's and its move shows in `movedUp`. A filed seat is one
 * row per tier and effort (`tier`, `effort`; null on the other rows).
 */
export const SeatKpiRow = z
  .strictObject({
    seat: z.enum(KPI_SEATS),
    tier: z.string().nullable(),
    effort: z.string().nullable(),
    issues: z.number().int(),
    /** of every Issue whose first lead started in the window; null when none did */
    share: z.number().nullable(),
    /** the light and open-light Issues moved up to the lead row, the open-lead ones to the strong row; 0 on the other seats */
    movedUp: z.number().int(),
    /**
     * first watches that ended passed or regressed, and the share that passed (null with none); on light, only the first
     * watches of ships by the light lead: a move-up shipped nothing on the seat and is its own figure (`SeatDelivery`)
     */
    firstWatches: z.number().int(),
    firstPassRate: z.number().nullable(),
    /** watches that ended regressed */
    regressions: z.number().int(),
    /** ships the gate or the machine refused */
    refusals: z.number().int(),
    /** median filed to closed of the ones closed, in ms; null with none closed */
    cycleP50Ms: z.number().nullable(),
    /** median time an Issue was in the working state, in ms */
    workingP50Ms: z.number().nullable(),
    /** dollars per Issue from the usage schema; null while it is not there */
    costPerIssue: z.number().nullable(),
    /**
     * of the row's shipped Issues, the share another Issue's fix followed within 72 hours (`read fix-follow`'s strict link),
     * over the ships whose 72 hours have passed; null with none. Work repos are not counted
     */
    fixFollow: z.number().nullable(),
    /**
     * red CI per lead attempt: the distinct heads on the row's attempts' branches whose pull-request CI ended failed or timed
     * out (several red workflows of one head count once; a cancelled or stood-in run does not count), over the attempts that
     * had a worktree. CI runs are kept 30 days, so an older head is not counted; null when no attempt had a worktree
     */
    redCiPerAttempt: z.number().nullable(),
    /**
     * red gates per lead attempt: the steps of the row's attempts that exited non-zero on a committed tree (not dirty, not a
     * placement fault) in the attempt's worktree or below it, over the attempts that had a worktree; null when none had one
     */
    redGatesPerAttempt: z.number().nullable(),
  })
  .meta({ id: 'SeatKpiRow' })
export type SeatKpiRow = z.infer<typeof SeatKpiRow>

/**
 * What one seat delivers, over a window, in the four figures the owner pays for (`definitions` says each in a line). `light`
 * follows the Issues the light rule seated, `lead` the Issues that started on the lead row, `leadMoveUp` those that started on
 * the lead row under a filed seat that asked for the move-up; the fields that only a move-up has are 0 or null on the seats
 * that cannot move up.
 */
export const SeatDelivery = z
  .strictObject({
    issues: z.number().int(),
    /** (a) first watches of ships by attempts that finished on the seat, ended passed or regressed */
    finishedWatches: z.number().int(),
    /** (a) the share of them that passed; null with none */
    finishedPassRate: z.number().nullable(),
    /** (b) the Issues moved up (light to the lead row, a move-up seat's lead to the strong row), and their share of `issues` (null with none) */
    movedUp: z.number().int(),
    movedUpShare: z.number().nullable(),
    /** (b) dollars the attempts that moved up cost, and the mean ms they ran before moving up; null while unmeasured */
    movedUpCost: z.number().nullable(),
    movedUpMs: z.number().nullable(),
    /** (c) watches that ended regressed, and per Issue (null with none) */
    regressions: z.number().int(),
    regressionsPerIssue: z.number().nullable(),
    /** (d) dollars of every session of the seat's Issues, moved-up attempts included, and per Issue; null while unmeasured */
    cost: z.number().nullable(),
    costPerIssue: z.number().nullable(),
  })
  .meta({ id: 'SeatDelivery' })
export type SeatDelivery = z.infer<typeof SeatDelivery>

/**
 * The share of moved-up Issues at which starting light costs as much as starting on the lead row. A light route costs
 * `lightAttempt + share * followUpAttempt` per Issue (every Issue runs a light attempt, the moved-up share then runs a
 * lead attempt), the lead route `leadAttempt`; they meet at `share = (leadAttempt - lightAttempt) / followUpAttempt`.
 */
export const MoveUpBound = z
  .strictObject({
    /** dollars per attempt: light attempts, lead-row attempts of Issues that started there, lead attempts that followed a move-up (the lead row's when fewer than three) */
    lightAttempt: z.number(),
    leadAttempt: z.number(),
    followUpAttempt: z.number(),
    share: z.number(),
    /** the same break-even in minutes (`moveUpTimeBound`): median ms of a light attempt that finished, of one that moved up before the lead took over, and of the lead row's Issue; null while a time is unmeasured */
    time: z
      .strictObject({
        lightFinishMs: z.number(),
        movedMs: z.number(),
        leadMs: z.number(),
        share: z.number(),
      })
      .nullable(),
  })
  .meta({ id: 'MoveUpBound' })
export type MoveUpBound = z.infer<typeof MoveUpBound>

/** The one-line definitions of the four figures, as `factory read kpis` carries them. */
export const SEAT_DELIVERY_DEFINITIONS = {
  finishedPass:
    'First pass of what finished: the share of first verifications that passed, over the attempts that shipped on the seat; an attempt that moved up shipped nothing and is not in it',
  movedUp:
    'Move-up share: the share of the seat’s Issues moved up (a light lead to the lead row, a move-up seat’s lead to the strong row), with the dollars and minutes the attempt spent before it moved',
  regressions:
    'Regressions per Issue: watches that ended regressed, over the Issues whose first lead started on the seat',
  cost: 'Cost per Issue: dollars of every session of those Issues, the light attempts of moved-up ones included',
} as const

/**
 * One move-up step over the window's Issues: `light` is the light lead's move to the lead row (a `moved_up` with no `to`),
 * `lead` the lead row's move to the strong row (`to` 'strong', a filed seat that asked for `moveUp`). `moved` counts the
 * Issues with an applied move of the step; `bySign` counts them by the sign their `why` names (`moveSignOf`), so a move whose
 * `why` names none is in no sign.
 */
export const MoveStepKpis = z
  .strictObject({
    moved: z.number().int(),
    bySign: z.strictObject({
      outOfDepth: z.number().int(),
      regressed: z.number().int(),
      stalled: z.number().int(),
      refusedShips: z.number().int(),
    }),
    outcomes: z.strictObject({
      done: z.number().int(),
      /** closed dropped, a cancelled one included */
      dropped: z.number().int(),
      /** a watch of a later attempt than the moved one ended regressed; it may overlap `done` */
      regressedAfter: z.number().int(),
      /** not closed */
      open: z.number().int(),
    }),
  })
  .meta({ id: 'MoveStepKpis' })
export type MoveStepKpis = z.infer<typeof MoveStepKpis>

export const SeatKpis = z
  .strictObject({
    rows: z.array(SeatKpiRow),
    /** the light Issues moved up, of the light Issues; null with none light */
    movedUpShare: z.number().nullable(),
    /** the move-up steps of the window's Issues: light to the lead row, and the lead row to the strong row */
    steps: z.strictObject({ light: MoveStepKpis, lead: MoveStepKpis }),
    /** the window's four figures for the light seat beside the lead row's and the move-up filed seat's, each defined in one line */
    delivery: z.strictObject({
      light: SeatDelivery,
      lead: SeatDelivery,
      leadMoveUp: SeatDelivery,
      definitions: z.strictObject({
        finishedPass: z.string(),
        movedUp: z.string(),
        regressions: z.string(),
        cost: z.string(),
      }),
    }),
    /**
     * Whether triage's `small` starts on the light seat now: the same four figures over the window of `days` days from
     * `from` (`TRIPWIRE_DAYS` days, reaching back until light has `targetWatches` finished first watches, at most `TRIPWIRE_MAX_DAYS`), whatever window
     * the page shows. `met` unless light is shown worse: the lower bound (at `confidence`, one-sided) of lead's pass rate
     * over light's is within `points`, and its move-up share is under `bound` (null while any figure is unmeasured, or
     * light has fewer than `minWatches` finished first watches); `failing` names each condition that is not met or not
     * measured. `passGap` and `regressionGap` are the gaps with their lower bounds, `passGap` in points and
     * `regressionGap` in regressions per Issue (light over lead; shown, not a condition).
     */
    tripwire: z.strictObject({
      points: z.number(),
      days: z.number().int(),
      from: z.string(),
      confidence: z.number(),
      targetWatches: z.number().int(),
      minWatches: z.number().int(),
      passGap: z.strictObject({ points: z.number(), lower: z.number() }).nullable(),
      regressionGap: z.strictObject({ perIssue: z.number(), lower: z.number() }).nullable(),
      light: SeatDelivery,
      lead: SeatDelivery,
      bound: MoveUpBound.nullable(),
      met: z.boolean().nullable(),
      failing: z.array(z.string()),
    }),
  })
  .meta({ id: 'SeatKpis' })
export type SeatKpis = z.infer<typeof SeatKpis>

export const KpiModel = z
  .strictObject({
    at,
    days: z.number().int(),
    window: z.strictObject({ from: at, to: at }),
    /** the consecutive windows behind every `history`, oldest first, none ending before the counting epoch; the last is `window` */
    windows: z
      .array(z.strictObject({ from: at, to: at }))
      .min(1)
      .max(HISTORY_WINDOWS),
    /** the counting epoch when it cut the windows (the first starts at it); null when it cut none */
    since: at.nullable(),
    kpis: z.array(Kpi),
  })
  .meta({ id: 'KpiModel' })
export type KpiModel = z.infer<typeof KpiModel>

/** The sizes triage answers, and `none` for an Issue it judged none. */
export const MIX_SIZES = [...ISSUE_SIZES, 'none'] as const

/** The Issues whose first lead started on one tier (`unknown` when the event names none), and their share of the window's. */
export const SeatTierShare = z
  .strictObject({ tier: z.string(), issues: z.number().int(), share: z.number() })
  .meta({ id: 'SeatTierShare' })
export type SeatTierShare = z.infer<typeof SeatTierShare>

/** The light row's Issues and the ones moved up; the share is null with no light Issue. */
const lightMoves = { issues: z.number().int(), movedUp: z.number().int(), movedUpShare: z.number().nullable() }

/**
 * Which tier the window's Issues started on, and where the light row ends: its move-up share by triage's size of the work
 * (the size of the Issue's latest settle that named one). Every size has a row.
 */
export const SeatMix = z
  .strictObject({
    tiers: z.array(SeatTierShare),
    lightBySize: z.array(z.strictObject({ size: z.enum(MIX_SIZES), ...lightMoves })),
  })
  .meta({ id: 'SeatMix' })
export type SeatMix = z.infer<typeof SeatMix>

/**
 * One of the windows before the current one, rebuilt from the events like a KPI's history. What became of its Issues is
 * counted up to now, so an older window has had longer to be moved up or to regress.
 */
export const SeatHistoryWindow = z
  .strictObject({
    window: z.strictObject({ from: at, to: at }),
    tiers: z.array(SeatTierShare),
    light: z.strictObject(lightMoves),
    /** the seat table's rows of the window, a filed seat one per tier and effort; `regressions` are watches that ended regressed */
    seats: z.array(
      z.strictObject({
        seat: z.enum(KPI_SEATS),
        tier: z.string().nullable(),
        effort: z.string().nullable(),
        issues: z.number().int(),
        regressions: z.number().int(),
        regressionsPerIssue: z.number().nullable(),
      }),
    ),
  })
  .meta({ id: 'SeatHistoryWindow' })
export type SeatHistoryWindow = z.infer<typeof SeatHistoryWindow>

/** The light-seat gate's figures over the window: what its tripwire decides on. */
export const SeatsModel = z
  .strictObject({
    at,
    days: z.number().int(),
    /** the last `days` days; it starts at the counting epoch when that falls inside them */
    window: z.strictObject({ from: at, to: at }),
    /** the current window's Issues by the seat their first lead ran on */
    seats: SeatKpis,
    /** when the open seat takes work (`FACTORY_OPEN_WHEN`), and whether every Claude account is closed on its weekly window now (null: not read) */
    open: z.strictObject({ when: z.enum(OPEN_WHEN), claudeShort: z.boolean().nullable() }),
    /** the current window's seat mix: the tier shares, and the light row's move-ups by size */
    mix: SeatMix,
    /** the windows of `days` days before the current one, oldest first, none ending before the counting epoch (the one it falls into starts at it) */
    history: z.array(SeatHistoryWindow).max(HISTORY_WINDOWS - 1),
  })
  .meta({ id: 'SeatsModel' })
export type SeatsModel = z.infer<typeof SeatsModel>

/** `?days=7`: a whole number of days, 1 to 90 (a query is text, so the number is read by the route). */
export const DaysQuery = z.object({
  days: z
    .string()
    .regex(/^[0-9]{1,2}$/, 'a whole number of days, 1 to 90')
    .refine((text) => Number(text) >= 1 && Number(text) <= 90, 'a whole number of days, 1 to 90')
    .optional(),
})
export type DaysQuery = z.infer<typeof DaysQuery>
export const DEFAULT_DAYS = 7

/** `?hours=24`: a whole number of hours, 1 to 336 (14 days, as long as the minute rows are kept). */
export const HoursQuery = z.object({
  hours: z
    .string()
    .regex(/^[0-9]{1,3}$/, 'a whole number of hours, 1 to 336')
    .refine((text) => Number(text) >= 1 && Number(text) <= 336, 'a whole number of hours, 1 to 336')
    .optional(),
})
export type HoursQuery = z.infer<typeof HoursQuery>
export const DEFAULT_HOURS = 24

// -- test failures -------------------------------------------------------------------------------------------------------

/**
 * The most runs one read lists, and the most tests it names per run and counts in `byTest`; `totalRuns`, `byStep`,
 * `byHost`, `omitted` and `totalTests` count the rest.
 */
export const TEST_FAILURE_RUNS = 50
export const TEST_FAILURE_NAMED = 20
/** how many branch names one CI test lists */
export const TEST_FAILURE_BRANCHES = 20
/** a shorter last part of a test's name stands in too many titles to say an Issue is about it */
export const TEST_FAILURE_ISSUE_PART = 12

export const TestFailuresQuery = z.object({
  /** the project's name, as `factory project list` prints it */
  repo: z.string().min(1).max(200),
  hours: HoursQuery.shape.hours,
  /** every word is in the suite, name or file of a failed or flaky test, in any case */
  test: z.string().trim().min(1).max(200).optional(),
})
export type TestFailuresQuery = z.infer<typeof TestFailuresQuery>

/**
 * The `factory slot run` steps of one repo that went red (an exit code other than 0) or recorded a failed or flaky test,
 * newest first, from `step_costs` and `test_result_rows`. Dirty runs are included. `byStep` and `byHost` count every such
 * run of the window, most first, and each sums to `totalRuns`; `byTest` counts them per test. With `test`, the runs
 * are those where a matching test failed or was flaky, and only matching tests are named and counted.
 *
 * `ci` is the other ledger: the tests the red CI runs of the same hours failed on (`ci_runs`, `ci_failed_tests`), those on
 * the most branches first. `test` narrows its tests by name and file; `readUntil` and `unread` say how far it is complete.
 */
export const TestFailuresModel = z
  .strictObject({
    at,
    repo: z.string(),
    hours: z.number().int(),
    test: z.string().nullable(),
    /** matching runs in the window; `runs` holds the newest of them */
    totalRuns: z.number().int(),
    byStep: z.array(z.strictObject({ step: z.string(), runs: z.number().int() })),
    byHost: z.array(z.strictObject({ host: z.string(), runs: z.number().int() })),
    /** failed and flaky tests of the window; `byTest` holds those on the most branches */
    totalTests: z.number().int(),
    byTest: z.array(
      z.strictObject({
        suite: z.string(),
        name: z.string(),
        file: z.string().nullable(),
        /** runs where it failed or was flaky, and the branches of those runs; a run with no branch adds to none */
        runs: z.number().int(),
        branches: z.number().int(),
        /** the same for the runs where it failed: flaky ones left out */
        failedRuns: z.number().int(),
        failedBranches: z.number().int(),
      }),
    ),
    runs: z.array(
      z.strictObject({
        /** when the run ended */
        at,
        step: z.string(),
        exitCode: z.number().int().nullable(),
        /** the HEAD the run was on; `dirty`: tracked files differed from it. Null: not read */
        commit: z.string().nullable(),
        dirty: z.boolean().nullable(),
        /** null: detached, or not read */
        branch: z.string().nullable(),
        host: z.string(),
        /** test results the run recorded; 0 on a red run: it wrote no JUnit, so no test can be named */
        results: z.number().int(),
        /** its failed and flaky tests, failed first. Empty on a red run with results: it failed outside a test */
        tests: z.array(
          z.strictObject({
            status: z.enum(['fail', 'flaky']),
            suite: z.string(),
            name: z.string(),
            file: z.string().nullable(),
            attempts: z.number().int(),
          }),
        ),
        /** failed and flaky tests of the run past the ones named */
        omitted: z.number().int(),
      }),
    ),
    ci: z.strictObject({
      /** when the newest red run whose log was read ended; null: none was read */
      readUntil: at.nullable(),
      /** red runs of the window whose log is not read yet, or gave no full answer */
      unread: z.number().int(),
      tests: z.array(
        z.strictObject({
          file: z.string(),
          name: z.string(),
          /** red runs that failed on it, and the branches of those runs */
          runs: z.number().int(),
          branches: z.number().int(),
          /** those branches, newest first */
          on: z.array(z.string()),
          /** when the first and the newest of those runs ended */
          since: at,
          last: at,
          /** of `runs`, those a later attempt of the same run passed */
          greenOnRerun: z.number().int(),
          /** an open Issue of the repo whose title holds the last part of the test's name, the oldest first; null: none */
          issue: z.string().nullable(),
        }),
      ),
    }),
  })
  .meta({ id: 'TestFailuresModel' })
export type TestFailuresModel = z.infer<typeof TestFailuresModel>

// -- friction ------------------------------------------------------------------------------------------------------------

export const FrictionCount = z
  .strictObject({
    /** a stable name for the count, grouped by `group` */
    key: z.string(),
    group: z.enum([
      'avoidable_touch',
      'orchestrator_steer',
      'team_act',
      'refusal',
      'stall',
      'lead_gone',
      'undelivered_note',
      'unreviewed_ship',
      'unstated_acceptance',
      'unproven_ci',
      'regression',
      'decision_answered',
      'signal',
      'api_transient',
      'api_refused',
      'ask_unneeded',
    ]),
    label: z.string(),
    count: z.number().int(),
    /** per Issue closed in the window; null when none closed */
    perIssue: z.number().nullable(),
    /** the same count over the window of the same length just before; null when that window is not comparable (it reaches back before the counting began), the row is keyed by its own time, or the comparison was not asked for */
    previous: z.number().int().nullable(),
  })
  .meta({ id: 'FrictionCount' })
export type FrictionCount = z.infer<typeof FrictionCount>

export const FrictionModel = z
  .strictObject({
    at,
    days: z.number().int(),
    /** `from` is the later of `days` ago and `since`: nothing older is counted */
    window: z.strictObject({ from: at, to: at }),
    /** the counting epoch, when it cuts the window: nothing older is counted; null when the window is whole */
    since: at.nullable(),
    /** Issues filed in the window */
    issues: z.number().int(),
    /** Issues closed in the window: what `perIssue` divides by, and the sample a rate stands on */
    closed: z.number().int(),
    counts: z.array(FrictionCount),
  })
  .meta({ id: 'FrictionModel' })
export type FrictionModel = z.infer<typeof FrictionModel>

// -- retro ---------------------------------------------------------------------------------------------------------------

/** A lead session of the window: where its transcript is, for the transcript pass (`factory retro`). */
export const RetroSession = z
  .strictObject({
    issue: z.string(),
    attempt: z.number().int(),
    model: z.string().nullable(),
    account: z.string().nullable(),
    /** null when the lead's hook did not report one, and for the read token */
    transcriptPath: z.string().nullable(),
  })
  .meta({ id: 'RetroSession' })
export type RetroSession = z.infer<typeof RetroSession>

/** One Issue of a sample a reader goes through: why it is in the sample, in the factory's own words. */
export const RetroSample = z
  .strictObject({
    issue: z.string(),
    why: z.string(),
    /** the duration that put it in (cycle for the slowest), when it is one */
    ms: z.number().nullable(),
  })
  .meta({ id: 'RetroSample' })
export type RetroSample = z.infer<typeof RetroSample>

/**
 * An earlier retro finding (or a throughput improvement) against the number it was filed to move: the figure it was filed
 * against and the way it should go, the Issue it became and when that shipped, and the figure now.
 */
export const RetroLedgerEntry = z
  .strictObject({
    signal: z.string(),
    title: z.string(),
    filedAt: at,
    issue: z.string().nullable(),
    /** the Issue's state, or null while the signal has none */
    state: z.string().nullable(),
    outcome: z.string().nullable(),
    shippedAt: at.nullable(),
    kpi: z.string(),
    before: z.number().nullable(),
    direction: z.enum(['up', 'down']),
    /** the KPI over this retro's window; null when the KPI is not measured or has no data */
    now: z.number().nullable(),
    /**
     * `not_shipped`: no ship yet. `partial`: the window began before the ship, so it mixes both. `after`: the whole window
     * is after the ship. `unknown`: no number to compare.
     */
    measured: z.enum(['not_shipped', 'partial', 'after', 'unknown']),
    /** better or worse than `before` by more than 5 % in the signal's direction; flat inside; null unless `after` or `partial` */
    moved: z.enum(['better', 'worse', 'flat']).nullable(),
  })
  .meta({ id: 'RetroLedgerEntry' })
export type RetroLedgerEntry = z.infer<typeof RetroLedgerEntry>

/**
 * What the owner said about an artifact in the window, in his words: the notes of his verdicts and his annotations, each with
 * the artifact, repo and Issue it was about, so a recurring preference can be written down where the next lead reads it.
 * Words are dropped for the read token (a work repository's words never leave it).
 */
export const RetroTaste = z
  .strictObject({
    verdicts: z.array(
      z.strictObject({
        artifact: z.string(),
        kind: z.enum(['concept', 'spec', 'report']),
        title: z.string(),
        repo: z.string(),
        issue: z.string(),
        verdict: z.enum(['looks_good', 'with_notes', 'changes']),
        note: z.string().nullable(),
        at,
      }),
    ),
    /** Decisions he answered with something other than the recommendation: the answer is his word on what to choose, and so on how much to ask */
    decisions: z.array(
      z.strictObject({
        decision: z.string(),
        repo: z.string(),
        issue: z.string(),
        question: z.string(),
        recommendation: z.string(),
        answer: z.string(),
        at,
      }),
    ),
    annotations: z.array(
      z.strictObject({
        artifact: z.string(),
        kind: z.enum(['concept', 'spec', 'report']),
        title: z.string(),
        repo: z.string(),
        issue: z.string(),
        revision: z.number().int(),
        quote: z.string(),
        comment: z.string(),
        /** how the lead handled it; null until it answered */
        disposition: z.enum(['applied', 'deferred', 'declined']).nullable(),
        dispositionNote: z.string().nullable(),
        at,
      }),
    ),
  })
  .meta({ id: 'RetroTaste' })
export type RetroTaste = z.infer<typeof RetroTaste>

// -- finders ---------------------------------------------------------------------------------------------------------------

export const Finder = z
  .strictObject({
    loop: z.enum(['friction', 'hygiene', 'selfwatch', 'throughput', 'retro', 'telemetry', 'basalt']),
    /** the kind of finding (stored as `loop_findings.class`) */
    finder: z.string(),
    status: z.enum(['open', 'probation', 'muted']),
    /** every Issue the finder filed */
    issues: z.number().int(),
    /** decided Issues in the judged window */
    decided: z.number().int(),
    /** of those, dropped or cancelled */
    noise: z.number().int(),
    /** noise / decided; null with nothing decided */
    share: z.number().nullable(),
    /** Issues of the finder not closed yet */
    open: z.number().int(),
    /** when a muted finder is asked again; null unless the window is over the share */
    mutedUntil: at.nullable(),
    /** subjects held: the finder filed two Issues for one finding key in one repo within a week, so it files no third until `until` */
    held: z.array(z.strictObject({ repo: z.string(), subject: z.string(), until: at })),
    /** the number the finder files against and is judged by, in words */
    figure: z.string(),
    /** the days after an Issue closes (a throughput finding: after it ships) that its figure is read again */
    readAfterDays: z.number().int(),
    /** Issues whose figure was read again and gave a verdict: moved + flat + worse */
    measured: z.number().int(),
    /** of the measured ones, the figure fell */
    moved: z.number().int(),
    /** of the measured ones, the figure stayed within the flat line */
    flat: z.number().int(),
    /** of the measured ones, the figure rose */
    worse: z.number().int(),
    /** Issues that ended with no figure to read (dropped, cancelled, no source): counted apart, never as moved */
    unmeasured: z.number().int(),
    /** list-price dollars of the usage sessions (lead and reviewer) of every Issue the finder filed; null while the usage schema cannot be read */
    dollars: z.number().nullable(),
  })
  .meta({ id: 'Finder' })
export type Finder = z.infer<typeof Finder>

export const FindersModel = z
  .strictObject({
    at,
    /** muted first, then probation, then open; then by loop and finder */
    finders: z.array(Finder),
  })
  .meta({ id: 'FindersModel' })
export type FindersModel = z.infer<typeof FindersModel>

// -- the judge ledger ----------------------------------------------------------------------------------------------------

/** The judges of the factory whose answers are checked afterwards against what happened (`read/judgments.ts`). */
export const LEDGER_JUDGES = ['steward', 'triage', 'screen', 'errand', 'errandNeeded'] as const
export type LedgerJudge = (typeof LEDGER_JUDGES)[number]

/** How an answer fared: it stood, the owner or the Issue's own course replaced it, the same thing came back, or it is too early to say. */
export const ANSWER_OUTCOMES = ['stood', 'overruled', 'raised_again', 'unknown'] as const
export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number]

export const JudgmentAnswer = z
  .strictObject({
    at,
    /** the Issue the answer was about, when it had one */
    issue: z.string().nullable(),
    subject: z.string(),
    answer: z.string(),
    outcome: z.enum(ANSWER_OUTCOMES),
    /** what a steward answer says it looked at, a line each, when it said */
    checked: z.string().optional(),
  })
  .meta({ id: 'JudgmentAnswer' })
export type JudgmentAnswer = z.infer<typeof JudgmentAnswer>

/** One judge over the window: its answers by what became of them. */
export const JudgmentLedger = z
  .strictObject({
    judge: z.enum(LEDGER_JUDGES),
    label: z.string(),
    /** the rule that says an answer did not stand, in one line */
    rule: z.string(),
    /** every answer the judge gave in the window */
    answers: z.number().int(),
    /** stood plus didNotStand: the answers whose outcome is known, the base of `share` */
    decided: z.number().int(),
    stood: z.number().int(),
    /** overruled or raised again */
    didNotStand: z.number().int(),
    /** no outcome yet: its horizon has not passed and nothing has contradicted it, or it is no judge's to decide (an old `judge` dismissal) */
    unknown: z.number().int(),
    /** didNotStand / (stood + didNotStand); null when none was decided */
    share: z.number().nullable(),
    /** the three newest answers that did not stand */
    newest: z.array(JudgmentAnswer),
  })
  .meta({ id: 'JudgmentLedger' })
export type JudgmentLedger = z.infer<typeof JudgmentLedger>

export const JudgmentsModel = z
  .strictObject({
    at,
    days: z.number().int(),
    /** the window the answers were given in; `from` is the later of `days` ago and the counting epoch */
    window: z.strictObject({ from: at, to: at }),
    since: at.nullable(),
    /** the share of did-not-stand answers over this many decided ones is a finding */
    findingShare: z.number(),
    findingMinAnswers: z.number().int(),
    judges: z.array(JudgmentLedger),
  })
  .meta({ id: 'JudgmentsModel' })
export type JudgmentsModel = z.infer<typeof JudgmentsModel>

/**
 * One worker of the factory whose answers are read afterwards: a judge of the ledger (a model prompt in agent-workflows) or
 * hygiene's document judgment (the finder's verdicts stand in for a judge line). The weekly retro ranks them by how often
 * a decided answer did not stand and files one signal for the prompt of the weakest.
 */
export const RetroWorker = z
  .strictObject({
    /** the ledger judge, or `hygiene` for the document judgment */
    worker: z.enum([...LEDGER_JUDGES, 'hygiene']),
    label: z.string(),
    /** the agw workflow that answers */
    workflow: z.string(),
    /** the path of its prompt in the agent-workflows repo */
    prompt: z.string(),
    answers: z.number().int(),
    decided: z.number().int(),
    stood: z.number().int(),
    didNotStand: z.number().int(),
    /** didNotStand / decided; null when none was decided */
    share: z.number().nullable(),
    /** fewer decided answers than `minAnswers`: too few to say anything of the prompt */
    tooFew: z.boolean(),
    /** the newest answers that did not stand, each with its subject and answer */
    cases: z.array(JudgmentAnswer),
    /** hygiene only: what became of the findings the finder filed (dropped counts dropped and cancelled Issues; flat, a figure read again as flat or worse) */
    verdicts: z.strictObject({ filed: z.number().int(), dropped: z.number().int(), flat: z.number().int() }).nullable(),
  })
  .meta({ id: 'RetroWorker' })
export type RetroWorker = z.infer<typeof RetroWorker>

// -- fix-follow ----------------------------------------------------------------------------------------------------------

const figure = {
  /** shipped Issues whose landed range the fix-causes loop has read */
  ships: z.number().int().min(0),
  /** shipped Issues whose ship recorded no landed range: counted apart, in no share */
  noRange: z.number().int().min(0),
  /** shipped Issues with a range the loop has not read yet */
  unread: z.number().int().min(0),
  /** of `ships`, those that landed 72 hours ago or longer */
  due72h: z.number().int().min(0),
  /** of `due72h`, those another Issue's fix followed within 72 hours */
  followed72h: z.number().int().min(0),
  /** `followed72h` of `due72h`; null while none is due */
  share72h: z.number().nullable(),
  due7d: z.number().int().min(0),
  followed7d: z.number().int().min(0),
  share7d: z.number().nullable(),
}

export const FixFollowFigures = z.strictObject(figure).meta({ id: 'FixFollowFigures' })
export type FixFollowFigures = z.infer<typeof FixFollowFigures>

export const FixFollowGroup = z.strictObject({ key: z.string(), ...figure }).meta({ id: 'FixFollowGroup' })

/** Whether the fault an alert filed came back by a day after its Issue closed (`read/fix-follow.ts`). */
export const FAULT_VERDICTS = ['quiet', 'same', 'other', 'unclear', 'not due'] as const
export type FaultVerdict = (typeof FAULT_VERDICTS)[number]

export const AlertFix = z
  .strictObject({
    issue: z.string(),
    repo: z.string(),
    shippedAt: at,
    day3: z.enum(FAULT_VERDICTS),
    day7: z.enum(FAULT_VERDICTS),
  })
  .meta({ id: 'AlertFix' })
export type AlertFix = z.infer<typeof AlertFix>

/** One shipped change another change's fix followed within 72 hours, with the fix that did it first. */
export const FixPair = z
  .strictObject({
    issue: z.string(),
    title: z.string(),
    short: z.string(),
    product: z.string(),
    /** the Issue whose fix followed; null: no Issue holds the commit */
    fix: z.string().nullable(),
    fixTitle: z.string().nullable(),
    fixShort: z.string().nullable(),
    landedAt: at,
  })
  .meta({ id: 'FixPair' })
export type FixPair = z.infer<typeof FixPair>

/** The most pairs `GET /v1/fix-follow` lists, newest ship first; `products` counts them all. */
export const FIX_PAIRS_MAX = 100

export const FixFollowModel = z
  .strictObject({
    at,
    days: z.number().int(),
    /** when the oldest landed range read landed; null while there is none */
    since: at.nullable(),
    total: FixFollowFigures,
    /** the shipped Issues an alert filed, newest ship first */
    alerts: z.array(AlertFix),
    /** per repo, most ships first */
    repos: z.array(FixFollowGroup),
    /** per product, most ships first */
    products: z.array(FixFollowGroup),
    /** the changes followed within 72 hours, at most `FIX_PAIRS_MAX` */
    pairs: z.array(FixPair),
    /** by the tier of the Issue's first lead */
    bySeat: z.array(FixFollowGroup),
    /** by the files the Issue's ships touched: 1-2, 3-9, 10+ */
    byFiles: z.array(FixFollowGroup),
  })
  .meta({ id: 'FixFollowModel' })
export type FixFollowModel = z.infer<typeof FixFollowModel>

// -- follow-ups -----------------------------------------------------------------------------------------------------------

/** How long after a ship the owner's act still counts as coming back to it (lens D8's window). */
export const FOLLOW_UP_WINDOW_DAYS = 14

/** The note the factory writes in the owner's name when he did an Errand or called it not needed (a Postgres regex): not his own words, so no follow-up. */
export const FOLLOW_UP_ERRAND_NOTE = '^The owner (did|says) the Errand '

/** `?repo=<project>&days=30`: the project's name, and the days to read (1 to 90). */
export const FollowUpsQuery = z.object({
  /** the project's name, as `factory project list` prints it */
  repo: z.string().min(1).max(200),
  days: DaysQuery.shape.days,
})
export type FollowUpsQuery = z.infer<typeof FollowUpsQuery>

/** What the owner did: filed the Issue by hand (origin `you`), or added a note or an amendment to one. */
export const FOLLOW_UP_ACTS = ['filed', 'noted', 'amended'] as const

export const FollowUp = z
  .strictObject({
    /** the Issue the owner filed or touched */
    issue: z.string(),
    kind: z.string().nullable(),
    act: z.enum(FOLLOW_UP_ACTS),
    at,
    title: z.string(),
    short: z.string(),
  })
  .meta({ id: 'FollowUp' })

export const FollowUpEntry = z
  .strictObject({
    followUp: FollowUp,
    /** the Issue of the same repo that shipped last before the act, within 14 days */
    followed: z.strictObject({ issue: z.string(), title: z.string(), short: z.string(), shippedAt: at }),
    hoursSinceShip: z.number().min(0),
    /** the plan row key of the followed Issue; null when no plan row filed it */
    planRow: z.string().nullable(),
  })
  .meta({ id: 'FollowUpEntry' })

/**
 * What the owner added after a ship, per shipped Issue: his hand filings (origin `you`) and his notes and amendments in
 * one repo that came within 14 days after the shipped event of another Issue of the repo, each attributed to the latest
 * such ship. `ships` are the Issues of the repo shipped in the window.
 */
export const FollowUpsModel = z
  .strictObject({
    at,
    repo: z.string(),
    days: z.number().int(),
    summary: z.strictObject({
      ships: z.number().int().min(0),
      followUps: z.number().int().min(0),
      /** `followUps` per 100 `ships`; null while no Issue shipped in the window */
      per100Ships: z.number().min(0).nullable(),
      /** of `followUps`, those whose followed Issue is a plan row */
      onPlanRows: z.number().int().min(0),
    }),
    /** newest first */
    entries: z.array(FollowUpEntry),
  })
  .meta({ id: 'FollowUpsModel' })
export type FollowUpsModel = z.infer<typeof FollowUpsModel>

// -- decided ------------------------------------------------------------------------------------------------------------------

/** The most entries one `read decided` answer holds; `offset` reaches the older ones. */
export const DECIDED_MAX_ENTRIES = 200

/** The days `read decided` reads when none is given. */
export const DECIDED_DEFAULT_DAYS = 30

/** Which stored lines `read decided` lists: the choices the leads took, the ideas they noticed, or both. */
export const DECIDED_KINDS = ['decided', 'idea', 'both'] as const

/** `?repo=<project>&days=30&kind=both&offset=0`: the project's name, the days to read (1 to 90), the kind and the page. */
export const DecidedQuery = z.object({
  /** the project's name, as `factory project list` prints it */
  repo: z.string().min(1).max(200),
  days: DaysQuery.shape.days,
  kind: z.enum(DECIDED_KINDS).optional(),
  /** the newest lines to skip: the next page starts at the `offset` plus the entries of this one */
  offset: z
    .string()
    .regex(/^[0-9]{1,6}$/, 'a whole number of lines to skip')
    .optional(),
})
export type DecidedQuery = z.infer<typeof DecidedQuery>

export const DecidedEntry = z
  .strictObject({
    kind: z.enum(['decided', 'idea']),
    issue: z.string(),
    title: z.string(),
    short: z.string(),
    shippedAt: at,
    /** the plan row key when the Issue was filed from a row; null when none filed it */
    planRow: z.string().nullable(),
    /** the line as the lead stated it on the ship */
    text: z.string(),
    /** a decided line: the text before its last "Revert:"; null for an idea and for a line without a Revert clause */
    choice: z.string().nullable(),
    /** a decided line: the text after its last "Revert:"; null for an idea and for a line without a Revert clause */
    revert: z.string().nullable(),
  })
  .meta({ id: 'DecidedEntry' })

/**
 * The Decided and Idea lines the leads stated on their ships (`issue ship --decided`, `--idea`) in one repo over the last
 * days, one entry per stored line, newest ship first, lines of one ship in the order stated. At most
 * `DECIDED_MAX_ENTRIES` entries past the asked offset; `hidden` is how many older ones follow them.
 */
export const DecidedModel = z
  .strictObject({
    at,
    repo: z.string(),
    days: z.number().int(),
    kind: z.enum(DECIDED_KINDS),
    /** the lines that matched: the skipped ones, `entries` and `hidden` together */
    total: z.number().int().min(0),
    hidden: z.number().int().min(0),
    entries: z.array(DecidedEntry),
  })
  .meta({ id: 'DecidedModel' })
export type DecidedModel = z.infer<typeof DecidedModel>

// -- machine -------------------------------------------------------------------------------------------------------------

/** The host's reading and the ceilings admission holds it to; a reading that failed is null. */
export const MachineModel = z
  .strictObject({
    at,
    /** the 1-minute load average */
    load: z.number().nullable(),
    loadCeiling: z.number(),
    /** swapped-out data in the last 300 s (MiB) and swap in use as a share of RAM (percent) */
    memory: z.strictObject({ swapoutMbPer300s: z.number(), swapUsedPct: z.number() }).nullable(),
    memoryCeilings: z.strictObject({ swapoutMbPer300s: z.number(), swapUsedPct: z.number() }),
  })
  .meta({ id: 'MachineModel' })
export type MachineModel = z.infer<typeof MachineModel>

// -- machine use ---------------------------------------------------------------------------------------------------------

export const MACHINE_USE_HOURS = ['1', '24', '168', '336'] as const
export const MACHINE_USE_DEFAULT_HOURS = '168'
export const MachineUseQuery = z.object({
  hours: z.enum(MACHINE_USE_HOURS).optional(),
  /** a step's full name, such as `app e2e` */
  step: z.string().min(1).max(200).optional(),
})
export type MachineUseQuery = z.infer<typeof MachineUseQuery>

/** Why a run of the window stayed on the mini, from the placement the step was stored with. */
export const MINI_CAUSES = [
  'needs_mini',
  'not_recognised',
  'not_admitted',
  'no_room_or_away',
  'held_after_red',
  'waited_for_host',
  'quick_lane',
  'mini_free',
  'other',
] as const
export type MiniCause = (typeof MINI_CAUSES)[number]

export const MachineUse = z
  .strictObject({
    name: z.string(),
    /** runs whose end lies in the window */
    runs: z.number().int(),
    /** of them, runs that stored no CPU figure: counted as runs, in no CPU sum */
    unmeasuredRuns: z.number().int(),
    cpuHours: z.number(),
    runHours: z.number(),
    /** share of every machine's CPU hours, percent; null when no CPU was measured at all */
    cpuSharePct: z.number().nullable(),
    redRuns: z.number().int(),
    /** what a start costs: median of a green run's duration minus its step's own time (`phases.stepMs`); null for the mini, or with no run that recorded it */
    medianStartMs: z.number().int().nullable(),
    /** how much slower than the mini by: median of a green run's duration minus the mini's median green duration of the same step, the start included; null for the mini, or with no shared step */
    medianSlowerThanMiniMs: z.number().int().nullable(),
    maxStepsAtOnce: z.number().int(),
    /** hours the minute samples say it offered slots, was up and offered none (away), did not answer (off), or has no sample */
    hoursOffered: z.number(),
    hoursAway: z.number(),
    hoursOff: z.number(),
    hoursUnrecorded: z.number(),
    /** steps holding a slot as a share of the slots offered, over the offered samples that name a count; null with none */
    offeredSlotUsePct: z.number().nullable(),
    lastContactAt: at.nullable(),
    /** its runs that ran in a warm box, by project, most first */
    boxRuns: z.array(z.strictObject({ project: z.string(), runs: z.number().int(), redRuns: z.number().int() })),
  })
  .meta({ id: 'MachineUse' })
export type MachineUse = z.infer<typeof MachineUse>

export const MachineUseModel = z
  .strictObject({
    at,
    hours: z.number().int(),
    from: at,
    /**
     * only with `?step=`: that step's runs of the window whatever its rank, by machine and, for the runs that stayed on
     * the mini, by cause; empty lists: no run has that name
     */
    step: z
      .strictObject({
        name: z.string(),
        machines: z.array(
          z.strictObject({
            name: z.string(),
            runs: z.number().int(),
            unmeasuredRuns: z.number().int(),
            cpuHours: z.number(),
          }),
        ),
        miniCauses: z.array(
          z.strictObject({
            cause: z.enum(MINI_CAUSES),
            runs: z.number().int(),
            unmeasuredRuns: z.number().int(),
            cpuHours: z.number(),
          }),
        ),
      })
      .optional(),
    machines: z.array(MachineUse),
    /** CPU hours per machine by the hour a run ended in (24 h), or the UTC day (longer) */
    series: z.strictObject({
      bucket: z.enum(['hour', 'day']),
      points: z.array(
        z.strictObject({
          at,
          cpuHours: z.record(z.string(), z.number()),
          /** `away`: it offered a slot in fewer than half of the recorded minutes; `unrecorded`: no minute was recorded */
          states: z.record(z.string(), z.enum(['there', 'away', 'unrecorded'])),
        }),
      ),
    }),
    /** what stayed on the mini, by cause, most CPU hours first; the steps with the most CPU hours in each, five at most */
    miniCauses: z.array(
      z.strictObject({
        cause: z.enum(MINI_CAUSES),
        runs: z.number().int(),
        unmeasuredRuns: z.number().int(),
        cpuHours: z.number(),
        topSteps: z.array(
          z.strictObject({
            name: z.string(),
            runs: z.number().int(),
            cpuHours: z.number(),
            /** the open Issue the throughput loop filed to let this step leave the mini; null or absent: none names it */
            repair: z.strictObject({ issue: z.string(), title: z.string(), short: z.string() }).nullable().optional(),
          }),
        ),
      }),
    ),
    /**
     * what the leads ran on the mini outside any test slot over the last 24 hours, whatever the window: the ten names
     * with the most processor hours, then `the rest`
     */
    leadWork: z.array(z.strictObject({ name: z.string(), cpuHours: z.number() })).optional(),
  })
  .meta({ id: 'MachineUseModel' })
export type MachineUseModel = z.infer<typeof MachineUseModel>

// -- machines ------------------------------------------------------------------------------------------------------------

/** One machine that runs work: the mini (the factory host) first, then each configured step host. */
export const MachineEntry = z
  .strictObject({
    /** `mini`, or the step host's name in the owner's settings */
    name: z.string(),
    role: z.enum(['factory', 'step-host', 'runner-mode']),
    /** `constrained`: it runs but is over a line; `off`: no step goes there */
    state: z.enum(['available', 'constrained', 'off']),
    /** why it is constrained or off, or which of its figures could not be read, in words; null: nothing to say */
    reason: z.string().nullable(),
    /** it is up and takes no step for a while by a limit of its own, which `reason` says; absent: it does not rest */
    resting: z.boolean().optional(),
    /** CPU and memory together; a figure the machine did not give is null */
    usage: z.strictObject({
      cpuBusyPct: z.number().nullable(),
      memoryUsedPct: z.number().nullable(),
      /** the mini's kernel level; a server host's stall against its placement line; the MacBook says only `critical` */
      memoryPressure: z.enum(['normal', 'warning', 'critical']).nullable(),
    }),
    /** the 1-minute load average and the ceiling it is held to (a step host: by its cores; the MacBook: the Mac's own) */
    load: z.number().nullable(),
    loadCeiling: z.number().nullable(),
    /** swap in use as a share of RAM, percent */
    swapUsedPct: z.number().nullable(),
    steps: z.strictObject({
      /** the steps holding a test slot on it */
      running: z.array(z.string()),
      /** the steps waiting for it: the mini's line, or the steps pinned to a step host */
      waiting: z.array(z.string()),
      /** how many it runs at once; null: no fixed count (a server host takes what fits), or not said */
      slots: z.number().int().nullable(),
    }),
    /** when it last answered; null: never read */
    lastContactAt: at.nullable(),
    /** the MacBook's runner mode only: serving and in use or idle, away from home, or off; null for any other machine */
    presence: z.enum(['in_use', 'idle', 'away', 'off']).nullable(),
    /** what it takes as a lead host, from the owner's setting; null: it takes no lead */
    leads: z
      .strictObject({
        /** how many leads at once; 0: no new one */
        atMost: z.number().int(),
        /** the projects whose leads it takes; a work project is named only to the owner's callers */
        projects: z.array(z.string()),
        /** the account ids its leads run on; null: not shown to this caller */
        accounts: z.array(z.string()).nullable(),
        /** the role names it takes; null: every seat */
        seats: z.array(z.string()).nullable(),
        silenceMinutes: z.number().int(),
        /** the Issues with an attempt on it whose lead is not gone */
        issues: z.array(z.string()),
        /** the mini's ssh link to it, up or down and since when; null: none is kept */
        link: z.strictObject({ up: z.boolean(), since: at }).nullable(),
      })
      .nullable(),
    /** the leads on it, a count only; null: it takes no lead */
    leadSeats: z
      .strictObject({
        /** started, not gone, not dormant, on an open Issue */
        running: z.number().int(),
        /** its ceiling; null: none stated, as for the mini */
        atMost: z.number().int().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'MachineEntry' })
export type MachineEntry = z.infer<typeof MachineEntry>

export const MachinesModel = z.strictObject({ at, machines: z.array(MachineEntry) }).meta({ id: 'MachinesModel' })
export type MachinesModel = z.infer<typeof MachinesModel>

// -- places --------------------------------------------------------------------------------------------------------------

export const PLACES_WINDOWS = ['24h', '7d'] as const
export type PlacesWindow = (typeof PLACES_WINDOWS)[number]
export const PlacesQuery = z.object({ window: z.enum(PLACES_WINDOWS).optional() })
export type PlacesQuery = z.infer<typeof PlacesQuery>

/** A step on a place or waiting for it; a work repo's steps are counted, never listed. */
export const PlaceRun = z
  .strictObject({
    step: z.string(),
    product: z.string(),
    since: at.nullable(),
    /** the Issue whose lead asked for it; null: a check nobody's worktree names */
    issue: z.number().int().nullable(),
  })
  .meta({ id: 'PlaceRun' })
export type PlaceRun = z.infer<typeof PlaceRun>

/** One place where work runs: a machine, GitHub's hosted jobs or GitHub's API reads. */
/** A machine's running checks and agents at work at one instant, each the mean of the hour around it; null: not read. */
export const PlaceLanePoint = z
  .strictObject({
    at,
    checks: z.number().min(0).nullable(),
    agents: z.number().min(0).nullable(),
    /** the products whose checks ran in that hour; a work repo's are "other work" */
    products: z.array(z.string()),
  })
  .meta({ id: 'PlaceLanePoint' })

export const Place = z
  .strictObject({
    /** `mini`, a step host's name, `github-jobs` or `github-reads` */
    key: z.string(),
    kind: z.enum(['machine', 'github']),
    /** what the screen calls it */
    name: z.string(),
    /** `full`: at its limit or work stands in line; `off`: no work goes there; `unread`: no figure says how loaded it is */
    state: z.enum(['full', 'room', 'off', 'unread']),
    reason: z.string().nullable(),
    /** `off` only because it rests by a limit of its own, which `reason` says; absent: it does not rest */
    resting: z.boolean().optional(),
    /** it does not answer */
    silent: z.boolean(),
    /** since when it has not answered; null while it answers, or with no contact on record */
    since: at.nullable(),
    used: z.number().nullable(),
    limit: z.number().nullable(),
    unit: z.enum(['load', 'jobs', 'reads']),
    memoryUsedPct: z.number().nullable(),
    memoryPressure: z.enum(['normal', 'warning', 'critical']).nullable(),
    running: z.array(PlaceRun),
    waiting: z.array(PlaceRun),
    /** steps of work repos, on it and in line */
    workRunning: z.number().int(),
    workWaiting: z.number().int(),
    /** why the waiting work stands there, from the record; null with none */
    waitingWhy: z.string().nullable(),
    /** share of the limit in use per hour of the window, 1 at the limit, oldest first; null: not read */
    hours: z.array(z.strictObject({ at, share: z.number().nullable() })),
    /** minutes of the window at or over the limit; null: not read */
    minutesAtLimit: z.number().int().nullable(),
    /** of GitHub's jobs: the most at once in the window; null elsewhere and with nothing read */
    peak: z.number().int().nullable(),
    /** a machine's last 24 hours, a point every 20 minutes; absent for GitHub, another window and an older server */
    lane: z.array(PlaceLanePoint).optional(),
  })
  .meta({ id: 'Place' })
export type Place = z.infer<typeof Place>

export const PlacesModel = z
  .strictObject({
    at,
    window: z.enum(PLACES_WINDOWS),
    /** the one sentence about the machines, why the waiting work cannot go elsewhere where the record says it, and in
     * `waits` that line without the reasons, for a place too narrow to hold them */
    head: z.strictObject({ title: z.string(), line: z.string().nullable(), waits: z.string().nullable() }),
    places: z.array(Place),
  })
  .meta({ id: 'PlacesModel' })
export type PlacesModel = z.infer<typeof PlacesModel>

/** One minute-sample of the host; a figure the host could not read at that minute is null. */
export const HostSample = z
  .strictObject({
    at,
    /** the 1-minute load average */
    load: z.number().nullable(),
    /** resident memory of all processes as a share of RAM, percent */
    memoryUsedPct: z.number().nullable(),
    /** swap in use as a share of RAM, percent */
    swapUsedPct: z.number().nullable(),
    /** swapped-out data in the last 300 s, MiB */
    swapoutMbPer300s: z.number().nullable(),
    /** the process count of `top`'s header at that minute */
    processes: z.number().int().nullable(),
    /** the header's CPU split, percent of all cores: user, system and idle (they sum to about 100) */
    cpuUserPct: z.number().nullable(),
    cpuSysPct: z.number().nullable(),
    cpuIdlePct: z.number().nullable(),
  })
  .meta({ id: 'HostSample' })
export type HostSample = z.infer<typeof HostSample>

/** Reset times of GitHub's rate limit this close are one window: its replicas answer a second or two apart. */
export const GITHUB_SAME_WINDOW_MS = 60_000

/** One hour of GitHub's core rate limit, the one every `gh` and API call of the owner's account shares. */
export const GithubHour = z
  .strictObject({
    /** when this window of the limit ends; it began an hour before */
    resetAt: at,
    /** the most any reading said was used, by everything on the account */
    used: z.number().int(),
    limit: z.number().int(),
    /** the server's own REST fetches in the window by caller (not its `gh` subprocesses): `counted` against the limit, `free` because GitHub answered unchanged, `refused` for a rate limit */
    calls: z.array(
      z.strictObject({
        caller: z.string(),
        counted: z.number().int(),
        free: z.number().int(),
        refused: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'GithubHour' })
export type GithubHour = z.infer<typeof GithubHour>

/** One process of the host's top list. */
export const HostProcess = z
  .strictObject({
    pid: z.number().int(),
    /** the executable's name, never its arguments */
    command: z.string(),
    /** share of one core, percent (above 100 on several cores) */
    cpuPct: z.number(),
    /** resident memory, MiB */
    memoryMb: z.number(),
  })
  .meta({ id: 'HostProcess' })
export type HostProcess = z.infer<typeof HostProcess>

/**
 * The host over the last 24 hours and its busiest processes, with the server's own version and start time (the Live
 * popover's facts). `samples` are oldest first, one a minute; fewer when the history is younger than 24 hours.
 */
export const HostHistoryModel = z
  .strictObject({
    at,
    version: z.string(),
    startedAt: at,
    samples: z.array(HostSample),
    topByCpu: z.array(HostProcess),
    topByMemory: z.array(HostProcess),
    /** GitHub's core budget over the last 24 hours, oldest first */
    github: z.array(GithubHour),
  })
  .meta({ id: 'HostHistoryModel' })
export type HostHistoryModel = z.infer<typeof HostHistoryModel>

// -- since you were here ---------------------------------------------------------------------------------------------------

export const SinceItem = z
  .strictObject({
    /** null for a dismissed signal that never became an Issue */
    issue: IssueRef.nullable(),
    title: z.string(),
    short: z.string(),
    repo: z.string().nullable(),
    at,
  })
  .meta({ id: 'SinceItem' })
export type SinceItem = z.infer<typeof SinceItem>

export const SinceCategory = z
  .strictObject({
    /** every Issue (or signal) of the category since `since`, counted once */
    count: z.number().int(),
    /** the newest 8 */
    items: z.array(SinceItem),
  })
  .meta({ id: 'SinceCategory' })
export type SinceCategory = z.infer<typeof SinceCategory>

export const SinceFiled = z
  .strictObject({
    count: z.number().int(),
    byOrigin: z.array(z.strictObject({ origin: z.enum(ISSUE_ORIGINS), count: z.number().int() })),
    items: z.array(SinceItem),
  })
  .meta({ id: 'SinceFiled' })
export type SinceFiled = z.infer<typeof SinceFiled>

/** How far back `GET /v1/since?from=` may reach. */
export const SINCE_FROM_MAX_DAYS = 31

/** `?from=<ISO instant>`: a fixed window the caller picks, in place of the stored start (the route refuses one in the future or over 31 days back). */
export const SinceQuery = z.object({
  from: z
    .string()
    .refine((text) => !Number.isNaN(Date.parse(text)), 'an ISO instant')
    .optional(),
})
export type SinceQuery = z.infer<typeof SinceQuery>

/**
 * What happened since the owner was last here (`GET /v1/since`). A read never moves the visit marker, for any caller:
 * it begins at the stored start (the first visit looks back 24 hours) or at `?from=`. The marker moves only by the
 * owner's visit mark, `POST /v1/since/visit` (`SinceVisit`): a call within 30 minutes of the last keeps `since`, a
 * later one starts at the last call.
 */
export const SinceModel = z
  .strictObject({
    at,
    /** where the band begins */
    since: at,
    categories: z.strictObject({
      /** applied `watch_passed`: shipped with verification */
      shipped: SinceCategory,
      /** applied `regressed` */
      failed: SinceCategory,
      /** closed as dropped */
      dropped: SinceCategory,
      /** signals the Judge turned away and Errands screened off */
      screen: SinceCategory,
      /** requests for the owner's hands that closed without him: their check said no, a lead whose Issue raised or joined them closed them as not needed, they expired, a newer request replaced them, or the still-needed look found them needless */
      errands: SinceCategory,
      filed: SinceFiled,
      /** incidents opened */
      incidents: SinceCategory,
    }),
  })
  .meta({ id: 'SinceModel' })
export type SinceModel = z.infer<typeof SinceModel>

/** The answer to the owner's visit mark: the band of the visit it registered, and whether it was his return after two hours or more away. */
export const SinceVisit = SinceModel.extend({
  /** the mark was a return after two hours or more away; the desk pass starts at once */
  returned: z.boolean(),
  /** where the absence this mark ended began, and its length: null and 0 on the first mark */
  awayFrom: at.nullable(),
  awayMs: z.number().int().min(0),
}).meta({ id: 'SinceVisit' })
export type SinceVisit = z.infer<typeof SinceVisit>

/** The body of the owner's visit mark: `letter` is the day of the daily letter whose link he opened the Console by (his first mark of the tab carries it); an empty body is a plain mark. */
export const SinceVisitRequest = z.strictObject({ letter: z.iso.date().optional() }).meta({ id: 'SinceVisitRequest' })
export type SinceVisitRequest = z.infer<typeof SinceVisitRequest>

// -- capacity loop ---------------------------------------------------------------------------------------------------------

/** One UTC day's figure; null when the day has nothing to compute it from (a count is 0, never null). */
export const CapacityDay = z
  .strictObject({
    /** the UTC date, `YYYY-MM-DD` */
    day: z.string(),
    value: z.number().nullable(),
  })
  .meta({ id: 'CapacityDay' })

/** What the waits for a test slot waited for: per reason (a wait that spent time under it) the count and the ms spent under it. */
export const SlotWaitReason = z
  .strictObject({
    /** `slots` every slot taken, `memory` the fit, `swap` swap growing, `load` the load gate, `unsized` no learned size or free-memory reading, `line` the waiters ahead, `host` a step that may leave waiting for a step host, `limit` the most such steps the mini runs at once */
    reason: z.enum(['slots', 'memory', 'swap', 'load', 'unsized', 'line', 'cores', 'class', 'host', 'limit']),
    waits: z.number().int(),
    totalMs: z.number(),
    p50Ms: z.number().nullable(),
    p90Ms: z.number().nullable(),
    maxMs: z.number().nullable(),
  })
  .meta({ id: 'SlotWaitReason' })

export const SlotWaitRepo = z
  .strictObject({
    repo: z.string(),
    waits: z.number().int(),
    totalMs: z.number(),
    p50Ms: z.number().nullable(),
    p90Ms: z.number().nullable(),
    maxMs: z.number().nullable(),
    byReason: z.array(SlotWaitReason),
  })
  .meta({ id: 'SlotWaitRepo' })

export const CapacityTotal = z
  .strictObject({ total: z.number(), perDay: z.array(CapacityDay) })
  .meta({ id: 'CapacityTotal' })

export const CapacityStep = z
  .strictObject({
    name: z.string(),
    runs: z.number().int(),
    maxPeakMib: z.number().int(),
    p80PeakMib: z.number(),
    medianDurationMs: z.number(),
    medianWaitMs: z.number(),
  })
  .meta({ id: 'CapacityStep' })

export const CapacityLeadCost = z
  .strictObject({
    repo: z.string(),
    attempts: z.number().int(),
    peakMibP80: z.number().int(),
  })
  .meta({ id: 'CapacityLeadCost' })

/** One repo's share of a reason kind's queued hours: the project name its Issues are stored under. */
export const CapacityReasonRepo = z
  .strictObject({ repo: z.string(), queuedHours: z.number(), issues: z.number().int() })
  .meta({ id: 'CapacityReasonRepo' })

/** One reason kind the queue waited for in the window. */
export const CapacityReason = z
  .strictObject({
    kind: z.string(),
    queuedHours: z.number(),
    /** of `queuedHours`, those this kind held an Issue by itself, so lifting it would have admitted it; absent: none */
    aloneHours: z.number().optional(),
    issues: z.number().int(),
    /** `queuedHours` and `issues` split by the repo the Issues were queued in, most hours first */
    byRepo: z.array(CapacityReasonRepo),
  })
  .meta({ id: 'CapacityReason' })

export const CapacityReaped = z
  .strictObject({ comm: z.string(), session: z.string(), reason: z.enum(['session', 'worktree']), at })
  .meta({ id: 'CapacityReaped' })

/**
 * The counting epoch (`config/throughput.json`) as a read says it: the time before which no sample counts, whether it
 * cut the asked window short, and where the counted window really starts when it did (`countingSince`, else null). A
 * figure over earlier days (a median) is absent until 3 days after the epoch.
 */
export const ThroughputEpoch = z
  .strictObject({ at, cut: z.boolean(), countingSince: at.nullable() })
  .meta({ id: 'ThroughputEpoch' })
export type ThroughputEpoch = z.infer<typeof ThroughputEpoch>

/**
 * What the capacity loop did over the last `days` days (`GET /v1/capacity-loop`), computed in SQL from the host samples,
 * the test-slot step costs, the lead samples and the reaper's rows, with the settings it tunes.
 */
export const CapacityLoopModel = z
  .strictObject({
    at,
    days: z.number().int(),
    /** the counted window: `from` is the asked start, or the epoch when it cut the window */
    window: z.strictObject({ from: at, to: at }),
    /** the counting epoch; null where none is configured */
    epoch: ThroughputEpoch.nullable(),
    /** Issues that closed (any outcome; the cycle KPI times only done and healed ones) */
    throughput: CapacityTotal,
    /**
     * what the queue waited for over the window, by reason kind (`factory.queue_intervals`), the kind with most queued hours
     * first: the hours Issues were queued for it and how many Issues. The kinds are the queue's (`memory` is the host's
     * reading, `memory_fit` the learned cost of a repo's lead against the free memory). `byRepo` names the repos behind a
     * kind's queued hours (which repo's `leads: N` binds a `claim`).
     */
    queueByReason: z.array(CapacityReason),
    /**
     * whether the `after` edges the factory added (triage, and the queue loop before it left; never one somebody stated) were needed, over the
     * edges added in the window: both Issues shipped (an accepted ship's commits) and touched a file in common (the
     * lockfiles and the plan aggregator left out) is `needed`, none in common `notNeeded`, an edge whose Issues did not
     * both ship `unknown`. `removed` counts the edges the factory took back while it still did. `stopped`: enough were measured and most were
     * not needed, so the factory stops adding that source's edges (`kernel/edge-need.ts`); `stopped` is what the loops decide, over the last 14 days ending with the window, whatever `days` was asked
     */
    edges: z.strictObject({
      /** the share of the measured edges of every source that were not needed; null when none was measured */
      notNeededShare: z.number().nullable(),
      bySource: z.array(
        z.strictObject({
          source: z.string(),
          added: z.number().int(),
          needed: z.number().int(),
          notNeeded: z.number().int(),
          unknown: z.number().int(),
          removed: z.number().int(),
          notNeededShare: z.number().nullable(),
          stopped: z.boolean(),
        }),
      ),
    }),
    /** host minutes whose load was above the ceiling in force that minute */
    minutesOverCeiling: CapacityTotal,
    /** the leads running per day: the mean of the minute samples' lead count */
    leadsRunning: z.array(CapacityDay),
    slotWait: z.strictObject({
      n: z.number().int(),
      p50Ms: z.number().nullable(),
      p90Ms: z.number().nullable(),
      perDayP50: z.array(CapacityDay),
      /** the waits that were granted or given up (`factory.slot_waits`; only those after the table existed), split by what each waited for: largest total first */
      byReason: z.array(SlotWaitReason),
      byRepo: z.array(SlotWaitRepo),
    }),
    /**
     * the configured step hosts by name, in list order: the steps each ran and the placements on it in the window; absent
     * when there is none
     */
    stepHosts: z
      .array(
        z.strictObject({
          name: z.string(),
          runs: z.number().int(),
          placements: z.number().int(),
          /** the steps holding a slot on it now */
          running: z.number().int().default(0),
          /** a host that is not always there (the MacBook's runner mode) says whether it serves now, how many steps it offers and why not; absent: always there */
          serving: z.boolean().optional(),
          offered: z.number().int().optional(),
          why: z.string().optional(),
          /** what a start costs: the median of a green run's duration less its step's own time, over `startRuns` runs; null: no such run */
          medianStartMs: z.number().nullable().default(null),
          startRuns: z.number().int().default(0),
          /** how much slower than the mini by: the median of a green run here less the median green run of the same step on the mini, over `slowerRuns` runs; null: no such run */
          medianSlowerThanMiniMs: z.number().nullable().default(null),
          slowerRuns: z.number().int().default(0),
          /** where the runs' time went (`StepPhases`), the largest total first; empty: no run recorded its phases */
          phases: z
            .array(
              z.strictObject({ phase: z.string(), runs: z.number().int(), medianMs: z.number(), totalMs: z.number() }),
            )
            .default([]),
        }),
      )
      .optional(),
    /**
     * where each step of the projects a step host admits stands off the mini, and why (issue 4653; every name that ran in
     * the window is listed, one its project does not declare included; a name whose newest run was never weighed for a host
     * reads `mini-only` with that run's reason): `proven` (declared
     * remote, or two green runs off the mini since its last disagreement), `trial` (undeclared: only to an idle host while the
     * mini makes it wait), `benched` (a host's bench runs), `mini-only` (a need only the mini has, `remote: false`, or
     * three disagreements in a week: 30 days); absent when no host is configured
     */
    stepStandings: z
      .array(
        z.strictObject({
          step: z.string(),
          state: z.enum(['proven', 'trial', 'benched', 'mini-only']),
          why: z.string(),
        }),
      )
      .optional(),
    /** the slot aim of `domains/capacity/slot-aim.ts`: the count it allows now (null before its first minute) */
    slotAim: z.strictObject({ target: z.number().int().nullable() }),
    /** the 8 steps with the largest peak memory */
    topSteps: z.array(CapacityStep),
    /** the 8 repos whose leads take most memory (80th percentile of the newest attempts' peaks) */
    leadCosts: z.array(CapacityLeadCost),
    /** processes the reaper signalled (TERM or KILL; a dry decision is not counted) */
    reaped: z.strictObject({ total: z.number().int(), perDay: z.array(CapacityDay), newest: z.array(CapacityReaped) }),
    /** the settings in force that this loop tunes */
    constants: z.strictObject({
      loadCeiling: z.number(),
      slots: z.number(),
      reaperGraceMs: z.number(),
      /** the memory gate: swapouts MiB per 300 s, and swap in use as a share of RAM, above which no lead is admitted */
      swapoutCeilingMb: z.number(),
      swapCeilingPct: z.number(),
      /** the load ceiling in multiples of `cores` */
      loadPerCore: z.number(),
      cores: z.number(),
    }),
  })
  .meta({ id: 'CapacityLoopModel' })
export type CapacityLoopModel = z.infer<typeof CapacityLoopModel>

const nullableNumber = z.number().nullable()

/**
 * The three questions `factory read throughput` and the retro answer first, each as one sentence with its figure and trend, so
 * nothing on top needs interpretation. Computed by the server (`read/throughput-answers.ts`); the Console draws them.
 */
export const ThroughputAnswers = z
  .strictObject({
    /** is the host the limit right now: the newest pressure level, swap and memory read, and what the head of the queue needs */
    host: z.strictObject({
      limit: z.boolean(),
      level: z.enum(['normal', 'warning', 'critical', 'unread']),
      sentence: z.string(),
      /** the newest host minute: swap in use and resident memory, percent of RAM; null when unread */
      swapUsedPct: nullableNumber,
      memoryUsedPct: nullableNumber,
      /** minutes at warning or critical in the counted window, of the minutes read */
      pressuredMinutes: z.number().int(),
      readMinutes: z.number().int(),
      /** the queue's own reason text when an Issue waits for memory (it names the free memory against what the lead takes) */
      waitingFor: z.string().nullable(),
    }),
    /** what queued Issues wait for: the reason kind with most queued hours that is a cost of the factory */
    queue: z.strictObject({
      sentence: z.string(),
      binding: z.strictObject({ kind: z.string(), hours: z.number(), issues: z.number().int() }).nullable(),
      /** the binding reason's queued hours per UTC day of the counted window, oldest first */
      perDay: z.array(z.strictObject({ day: z.string(), hours: z.number() })),
      /** every reason's hours in the window, most first (the detail) */
      byReason: z.array(z.strictObject({ kind: z.string(), hours: z.number(), issues: z.number().int() })),
    }),
    /** the largest avoidable cost: the tenant class over its budget, else the open improvement with the most minutes */
    cost: z.strictObject({
      kind: z.enum(['tenant', 'improvement', 'none']),
      sentence: z.string(),
      /** tenant: MiB over the budget; improvement: its cost in minutes; none: null */
      figure: nullableNumber,
      unit: z.enum(['MiB', 'minutes']).nullable(),
      /** tenant: the class's mean MiB per UTC day against `budgetMib` */
      perDay: z.array(z.strictObject({ day: z.string(), mib: z.number() })),
      budgetMib: z.number().int(),
      /** improvement: the finding, with its figures before, target and after */
      finding: z
        .strictObject({
          id: z.string(),
          project: z.string(),
          kpi: z.string(),
          subject: z.string(),
          before: z.number(),
          target: z.number(),
          after: nullableNumber,
          unit: z.string(),
          issue: z.string().nullable(),
        })
        .nullable(),
    }),
  })
  .meta({ id: 'ThroughputAnswers' })
export type ThroughputAnswers = z.infer<typeof ThroughputAnswers>

/**
 * One closed Issue's lead wall time, or the sum over Issues, split into the seven places it went, in seconds. The places
 * are exclusive and take time in this order, each only what the ones before it did not: the owner (the Issue waited on a
 * person), a step (a `factory slot run` was running), a slot (one was queued), the merge lock (queued for the window), CI
 * (a run of the lead's branch was queued or running), a turn (the lead's model was working), and idle (everything else).
 * So the seven add up to `wallSeconds`.
 */
export const LeadSplit = z.strictObject({
  /** the Issue waited on a person: a Decision, a verdict, an Errand, or another person's review of its pull request */
  ownerSeconds: z.number(),
  /** a test step ran in a slot, inside the lead's worktree */
  stepSeconds: z.number(),
  /** a step of the lead waited for a slot */
  slotWaitSeconds: z.number(),
  /** a `factory merge-lock` of the lead waited for the project's merge window */
  mergeLockSeconds: z.number(),
  /** a CI run of the lead's branch was queued or running */
  ciSeconds: z.number(),
  /** the lead's session was in a turn: the model worked, or a tool ran for it */
  turnSeconds: z.number(),
  /** none of the above: the lead was quiet with nothing measured under it */
  idleSeconds: z.number(),
})
export type LeadSplit = z.infer<typeof LeadSplit>

/** One instant of the series: the leads running and the Issues queued, with the queue by reason and by repo. */
export const ThroughputSeriesPoint = z
  .strictObject({
    /** the bucket's start; the counts are read at this instant */
    at,
    /** lead attempts started at `at` and neither gone nor ended by their Issue's close (`lead_attempts`, `issue_events`), in total and by the Issue's repo */
    running: z.number().int(),
    runningByRepo: z.record(z.string(), z.number().int()),
    /** Issues in an open queue interval at `at` (`queue_intervals`), in total, by the kind of the reason and by repo */
    queued: z.number().int(),
    queuedByReason: z.record(z.string(), z.number().int()),
    queuedByRepo: z.record(z.string(), z.number().int()),
    /** the most leads running and Issues queued the host's minute samples of the bucket held; null where the bucket has no sample */
    peakRunning: z.number().int().nullable(),
    peakQueued: z.number().int().nullable(),
  })
  .meta({ id: 'ThroughputSeriesPoint' })

/**
 * Leads running and Issues queued over the window, a point per bucket, from the events the factory already stores: no counter
 * of its own. `queuedByReason` and `queuedByRepo` start where `queue_intervals` starts; before it
 * only `peakQueued` (the host's minute samples) tells.
 */
export const ThroughputSeries = z
  .strictObject({
    /** 5 minutes up to a day, 15 up to three days, else an hour (the host timeline's bucket) */
    bucketMinutes: z.number().int(),
    points: z.array(ThroughputSeriesPoint),
  })
  .meta({ id: 'ThroughputSeries' })

/** The windows before the asked one that `ThroughputModel.project[].history` carries at most. */
export const SCORECARD_HISTORY_WINDOWS = 3

/**
 * Where the host's memory and CPU went over the last `hours` hours (`GET /v1/throughput`), computed in SQL from the
 * host samples, the per-minute class rows and the notable-process rows, over `[now - hours, now)`. A key's per-minute
 * total is the sum of its rows' `footprint_mib` (and `cpu_ms`) at one minute; its `footprintMib` is the sum of those
 * totals over the window's minutes divided by `host.minutes`, so a minute the key is absent counts 0.
 */
export const ThroughputModel = z
  .strictObject({
    at,
    hours: z.number().int(),
    /** the counted window: `from` is the asked start, or the epoch when it cut the window */
    window: z.strictObject({ from: at, to: at }),
    /** the counting epoch; null where none is configured */
    epoch: ThroughputEpoch.nullable(),
    answers: ThroughputAnswers,
    series: ThroughputSeries,
    host: z.strictObject({
      /** snapshot minutes in the window: the distinct minutes with class rows; the divisor of every mean below */
      minutes: z.number().int(),
      /** the minute rows of `host_samples`; every figure is null when the window has no reading of it (p50 is `percentile_cont(0.5)`) */
      signals: z.strictObject({
        /** host minutes by the kernel's memory pressure level: 1 normal, 2 warning, 4 critical, unread when null */
        pressureMinutes: z.strictObject({
          normal: z.number().int(),
          warning: z.number().int(),
          critical: z.number().int(),
          unread: z.number().int(),
        }),
        load: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        cpuIdlePct: z.strictObject({ p50: nullableNumber, min: nullableNumber }),
        /** the header's user and system CPU shares, percent of all cores; null where the minutes stored before the split read none */
        cpuUserPct: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        cpuSysPct: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        /** user plus system CPU, percent of all cores (a minute with no split reads 100 minus idle) */
        cpuBusyPct: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        /** memory in use (app, wired and compressed) and swap in use, bytes; null where the minutes read none */
        memoryUsedBytes: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        swapUsedBytes: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        compressorMib: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        swapUsedPct: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        processes: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        /** mean busy cores from the kernel's tick counters, over the minutes that read them; the classes' `cores` add up to it */
        busyCores: nullableNumber,
        /** processes started per second, from the pid counter */
        processStartsPerSecond: z.strictObject({ p50: nullableNumber, max: nullableNumber }),
        /** free space of the swap volume: the smallest reading, and the newest */
        vmFreeGib: z.strictObject({ min: nullableNumber, last: nullableNumber }),
      }),
      /** the CPU the collector's own child processes took, over the minutes it was measured */
      collector: z.strictObject({
        /** minutes with `collector_cpu_ms` read */
        minutes: z.number().int(),
        /** sum of `collector_cpu_ms` over 1000 */
        cpuSeconds: z.number(),
        /** `cpuSeconds` over `minutes * 60`: the share of one core; null when no minute was measured */
        coreShare: nullableNumber,
      }),
      /**
       * all eight classes (lead, step, tenant, factory, system, owner, other, and `unseen`: the busy CPU no other holds,
       * with no footprint), zeros when absent, largest footprint first then by name. `lead` also holds the short step
       * trees that ended between two samples, so `step` is a lower bound: the step ledger is the figure for steps
       */
      byCause: z.array(
        z.strictObject({
          class: z.string(),
          /** mean MiB per minute, over `host.minutes`, an integer */
          footprintMib: z.number().int(),
          /** the largest per-minute total */
          peakMib: z.number().int(),
          /** sum of `cpu_ms` (nulls ignored) over 1000, one decimal */
          cpuSeconds: z.number(),
          /** `cpuSeconds` over `host.minutes * 60`, two decimals (0 with no minutes): the mean cores in use */
          cores: z.number(),
          /** mean processes per minute, one decimal */
          procs: z.number(),
          /** the class's part of the footprint of all classes together, 0 to 1, four decimals (0 with no footprint) */
          share: z.number(),
        }),
      ),
      /**
       * the tenant class (launchd jobs and VMs) against its budget (`DEFAULT_TENANT_BUDGET_MIB`): the class's `footprintMib` over
       * the window, whether it is over the budget, and the repo the daily ranking files a finding on when the 7 days are over it
       */
      tenantBudget: z.strictObject({
        budgetMib: z.number().int(),
        footprintMib: z.number().int(),
        over: z.boolean(),
        project: z.string(),
      }),
      /** lead and step rows with a repo, per repo: the 20 largest by footprint, then repo name */
      byRepo: z.array(
        z.strictObject({
          repo: z.string(),
          footprintMib: z.number().int(),
          peakMib: z.number().int(),
          cpuSeconds: z.number(),
          /** the part of `footprintMib` that is leads, by the same mean rule */
          leadMib: z.number().int(),
          /** the part of `footprintMib` that is steps */
          stepMib: z.number().int(),
        }),
      ),
      /** tenant rows with a tenant, per tenant: the 20 largest by footprint, then tenant name */
      byTenant: z.array(
        z.strictObject({
          tenant: z.string(),
          footprintMib: z.number().int(),
          peakMib: z.number().int(),
          cpuSeconds: z.number(),
        }),
      ),
      /** notable processes grouped by name, class, repo and tenant (a null groups with a null): the 15 with the largest peak, then name */
      topProcesses: z.array(
        z.strictObject({
          name: z.string(),
          class: z.string(),
          repo: z.string().nullable(),
          tenant: z.string().nullable(),
          /** the largest `footprint_mib` of the group */
          peakMib: z.number().int(),
          /** sum of `cpu_ms` (nulls ignored) over 1000, one decimal */
          cpuSeconds: z.number(),
          /** minutes the group was a notable process */
          minutes: z.number().int(),
          /** the largest `grown_mib` of the group, null when it never grew */
          grownMib: z.number().int().nullable(),
        }),
      ),
      /**
       * the newest host minute of the window, as amounts (what the page leads with): each figure null where that minute
       * read none; `cores` is the host's, null where the server does not know it. Null with no minute in the window.
       */
      now: z
        .strictObject({
          at,
          /** user plus system CPU, percent of all cores */
          cpuBusyPct: nullableNumber,
          /** the 1-minute load average, the ceiling in force that minute (cores times the load per core) and the cores */
          load: nullableNumber,
          loadCeiling: nullableNumber,
          cores: z.number().int().nullable(),
          ramBytes: nullableNumber,
          memoryUsedBytes: nullableNumber,
          swapUsedBytes: nullableNumber,
          swapTotalBytes: nullableNumber,
          /** the kernel pressure level (1, 2 or 4) */
          pressureLevel: z.number().int().nullable(),
        })
        .nullable(),
      /**
       * the host signals over the window in equal buckets (5 minutes up to 24 hours, 15 up to 72, else 60), oldest first, a
       * bucket with no sample left out: the worst pressure level and the largest CPU, memory and swap use and load of the bucket
       */
      timeline: z.strictObject({
        bucketMinutes: z.number().int(),
        points: z.array(
          z.strictObject({
            at,
            /** the largest kernel pressure level read in the bucket (1, 2 or 4), null when none was read */
            pressureLevel: z.number().int().nullable(),
            swapUsedPct: nullableNumber,
            cpuBusyPct: nullableNumber,
            memoryUsedBytes: nullableNumber,
            swapUsedBytes: nullableNumber,
            load: nullableNumber,
          }),
        ),
      }),
      /**
       * the last 15 minutes of the host as they were sampled, one point per minute, oldest first (a minute with no sample is
       * left out; none when the newest sample is older than that): what the host cards draw beside their figure. The newest
       * point is the minute `now` reads.
       */
      recent: z.array(
        z.strictObject({
          at,
          cpuBusyPct: nullableNumber,
          memoryUsedBytes: nullableNumber,
          swapUsedBytes: nullableNumber,
          load: nullableNumber,
        }),
      ),
    }),
    /**
     * Test runs per project and the flaky tests, from `step_costs` and the stored test results over the same window (by `at`, the
     * end of a run). A run is a row of `step_costs`; it failed when its exit code is not 0 (a run killed at its limit is 124).
     * A test is its file, suite and name. A flake is a test that, at one commit and over clean-tree runs only, passed on a
     * retry within a run (a `flaky` result) or has both a pass and a fail; a run counts a test once, failed when any of its
     * results of that test failed.
     */
    tests: z.strictObject({
      /** every project with a run in the window, by name */
      byProject: z.array(
        z.strictObject({
          repo: z.string(),
          runs: z.number().int(),
          failedRuns: z.number().int(),
          /** sum of `duration_ms` over 60000, one decimal */
          runMinutes: z.number(),
          /** the same over the failed runs: the slot-minutes that bought nothing */
          failedRunMinutes: z.number(),
          /** runs a caller's signal ended (land stopping its proof, a session ending): no failed runs */
          stoppedRuns: z.number().int(),
          /** their slot-minutes: used, and bought nothing */
          stoppedRunMinutes: z.number(),
          /** test results the runs of the window stored */
          testResults: z.number().int(),
          /** distinct tests with a flake in the window */
          flakyTests: z.number().int(),
          /** always null: its denominator, every clean result of the window, is too many rows to group per read */
          flakeRate: nullableNumber,
        }),
      ),
      /** the steps of the window per host (`coalesce(host, 'mini')`), by name; a host with no step is absent */
      byHost: z.array(
        z.strictObject({
          host: z.string(),
          runs: z.number().int(),
          failed: z.number().int(),
          /** sum of `duration_ms` over 60000, one decimal */
          minutes: z.number(),
          /** the wait for the slot (`wait_ms`) of the runs, median and 90th percentile; null when no run read one */
          waitP50Ms: nullableNumber,
          waitP90Ms: nullableNumber,
          durationP50Ms: nullableNumber,
          /** runs on the mini that found a red off the mini green */
          disagreed: z.number().int(),
        }),
      ),
      /**
       * The steps its project declared remote and that were placed or ran on the step host in the window: where they ran,
       * why the mini kept them, and the hold a disagreement put them under (issue 2028).
       */
      remote: z.strictObject({
        /**
         * Every project that declares a step remote in its `project.yaml` or that the owner admitted to the step host
         * (`FACTORY_STEP_HOSTS`), by name: whether it is admitted (a step of one that is not never leaves the mini),
         * the steps it declares `remote: true`, and the placements of its steps in the window on the step host and on the mini.
         */
        projects: z.array(
          z.strictObject({
            project: z.string(),
            admitted: z.boolean(),
            declared: z.array(z.string()),
            placedVps: z.number().int(),
            placedMini: z.number().int(),
          }),
        ),
        /** the lines above which production's pressure on the step host refuses a step, and what they come from */
        pressure: z.strictObject({
          memoryPct: z.number(),
          ioPct: z.number(),
          from: z.enum(['default', 'baseline']),
          /** probe samples with no step running (the last 3 days): how many, over how many hours, their 99th percentiles; null: none */
          baseline: z
            .strictObject({
              samples: z.number().int(),
              spanHours: z.number(),
              memoryP99: z.number(),
              ioP99: z.number(),
            })
            .nullable(),
        }),
        steps: z.array(
          z.strictObject({
            step: z.string(),
            /** runs of the window: on the mini, and off it (`vpsRuns`: every step host together) */
            miniRuns: z.number().int(),
            vpsRuns: z.number().int(),
            /** placements of the window: on a step host (`vps`: any of them), or on the mini because a slot was free, no host had room, the move was not worth it (`rankHosts`), or the step was benched (stored as the placement reason `held`) */
            placed: z.strictObject({
              vps: z.number().int(),
              free: z.number().int(),
              noRoom: z.number().int(),
              notSooner: z.number().int(),
              benched: z.number().int(),
            }),
            /** the bench now (or the last one, ended): its length, when it ends, the disagreements in its chain; null: none in the ledger */
            bench: z
              .strictObject({
                active: z.boolean(),
                benchMs: z.number().int(),
                until: at,
                disagreements: z.number().int(),
              })
              .nullable(),
            /** the newest disagreement and what the red run failed on */
            lastDisagreement: z
              .strictObject({
                at,
                tests: z.array(
                  z.strictObject({
                    name: z.string(),
                    durationMs: z.number().int(),
                    timeoutMs: z.number().int().nullable(),
                  }),
                ),
                tail: z.string().nullable(),
              })
              .nullable(),
          }),
        ),
      }),
      /** the 20 flaky tests with the most flaky commits, then the newest flake, then name and file */
      flaky: z.array(
        z.strictObject({
          repo: z.string(),
          /** null: the runner named none, or the result is older than the column */
          file: z.string().nullable(),
          suite: z.string(),
          name: z.string(),
          /** commits at which the test was flaky */
          flakyCommits: z.number().int(),
          /** clean-tree runs of those commits, and how many of them had a failed attempt */
          runs: z.number().int(),
          failures: z.number().int(),
          /** when the first and the newest flaky commit first showed it: a pass on retry, or the later of its first pass and fail */
          firstFlakeAt: at,
          lastFlakeAt: at,
        }),
      ),
    }),
    /**
     * Each Issue closed in the window (an applied event into `closed`), over its lead's wall time: from the start of its
     * first lead after the Issue's previous close, if any, to the close. An Issue whose lead never started is not in it.
     * A step or merge window is the lead's when its directory is inside the lead's worktree (a step of an older row, with
     * no directory, when its name begins with the worktree's `factory-<issue>-<attempt>`).
     */
    lead: z.strictObject({
      /** Issues in the split */
      closed: z.number().int(),
      wallSeconds: z.number(),
      split: LeadSplit,
      /** the Issues with the longest wall time, at most 50, then Issue number */
      issues: z.array(
        z.strictObject({
          issue: z.string(),
          repo: z.string(),
          closedAt: at,
          wallSeconds: z.number(),
          split: LeadSplit,
        }),
      ),
    }),
    /** one scorecard per project that closed an Issue, ran a step, finished a CI run or took the merge window in the window: most slot minutes first, then repo name */
    project: z.array(
      z.strictObject({
        repo: z.string(),
        /** Issues closed in the window, whether or not their lead is in `lead` */
        closedIssues: z.number().int(),
        /** the project's `factory slot run` steps over the window, every step of the repo, a lead's or not */
        slot: z.strictObject({
          steps: z.number().int(),
          /** the minutes the steps ran */
          minutes: z.number(),
          /** `minutes` over `closedIssues`, null when none closed */
          minutesPerClosedIssue: nullableNumber,
          /** the minutes the steps waited for a slot, and the median and 90th percentile of one wait */
          waitMinutes: z.number(),
          waitP50Ms: nullableNumber,
          waitP90Ms: nullableNumber,
          /** the longest single wait */
          waitMaxMs: nullableNumber,
          /** the largest peak memory of a step, null when none was measured */
          peakMib: z.number().int().nullable(),
          /** the step that made `peakMib` (the newest of equal ones): its slot name, host, branch, commit and end */
          peakStep: z
            .strictObject({
              name: z.string(),
              host: z.string(),
              branch: z.string().nullable(),
              commit: z.string().nullable(),
              at: z.string(),
            })
            .nullable(),
          /** steps that exited non-zero, and their minutes */
          failedSteps: z.number().int(),
          failedMinutes: z.number(),
        }),
        /** the steps by tier: `fast` is `check-fast`, `full` is `check`, any other step is its own last word; most total minutes first */
        check: z.strictObject({
          /**
           * one whole lead check that ended in the window: the steps of one worktree on one head revision, each asked for
           * less than 2 minutes after the ones before it ended, from the first step's wait to the last step's end
           */
          run: z.strictObject({ runs: z.number().int(), p50Ms: nullableNumber, p90Ms: nullableNumber }),
          tiers: z.array(
            z.strictObject({
              tier: z.string(),
              runs: z.number().int(),
              p50Ms: z.number(),
              p90Ms: z.number(),
            }),
          ),
        }),
        /**
         * the finished CI runs (success, failure or timed out; a cancelled or skipped one is left out). A run that only
         * stood in for its head's green run (`stoodIn`) is counted apart and is in none of the other figures.
         */
        ci: z.strictObject({
          runs: z.number().int(),
          /** started to finished, summed */
          minutes: z.number(),
          /** the run was created to the run started, summed: near 0 while jobs wait, see `runnerWait*` */
          queueMinutes: z.number(),
          p50Minutes: nullableNumber,
          p90Minutes: nullableNumber,
          /**
           * one head commit's CI, from its runs' first attempt's start to its last finish, over the heads whose last first
           * attempt finished in the window. Left out: scheduled and hand-started runs, a head with a cancelled run, a head
           * whose workflow only stood in; a run still going is not in the ledger, so its head reads short until it ends
           */
          heads: z.number().int(),
          headP50Minutes: nullableNumber,
          headP90Minutes: nullableNumber,
          /** reruns (attempts above 1) of the counted runs that ended in the window; not in the head figures above */
          reruns: z.number().int(),
          /** runs that ended red or timed out, and their minutes */
          failedRuns: z.number().int(),
          failedMinutes: z.number(),
          /** runs of the window whose only job that ran was the stand-in `proven`, left out of every figure here */
          stoodIn: z.number().int(),
          /** the minutes of the runs' jobs on runners, summed over the runs whose jobs were read (hosted and self-hosted) */
          jobMinutes: z.number(),
          /** `jobMinutes` over the Issues the project closed in the window, null when it closed none */
          jobMinutesPerClosedIssue: nullableNumber,
          /** the longest wait of one hosted job of a run, from created to started, at the median and 90th percentile over the runs; null when no run's jobs were read */
          runnerWaitP50Minutes: nullableNumber,
          runnerWaitP90Minutes: nullableNumber,
        }),
        /** the work done on the host (`slot.minutes`) against the work done in CI (`ci.minutes`) */
        localToCi: z.strictObject({
          localMinutes: z.number(),
          ciMinutes: z.number(),
          /** local over local plus CI, null when both are 0 */
          localShare: nullableNumber,
        }),
        /** `factory merge-lock` calls that ended in the window: asked to got, and got to gave back */
        mergeLock: z.strictObject({
          windows: z.number().int(),
          waitMinutes: z.number(),
          /** the 90th percentile and the longest of one wait, null when no call ended */
          waitP90Minutes: nullableNumber,
          waitMaxMinutes: nullableNumber,
          holdMinutes: z.number(),
          /** calls that got the window and exited 0 */
          merged: z.number().int(),
          /** got the window, held it 20 s or longer and did not merge, and the minutes they held it */
          burned: z.number().int(),
          burnedMinutes: z.number(),
          /**
           * The share of acquired windows whose head had green CI on entry, over those that said (a `--no-ci` call counts as
           * not green); null when none did
           */
          enteredGreen: nullableNumber,
          /** calls during whose wait a later request got the window first */
          overtaken: z.number().int(),
          /** calls that never got the window */
          gaveUp: z.number().int(),
          /** the median hold of the merged windows only (`ProjectMerge`'s takes every held window), null when none merged */
          holdMedianMinutes: nullableNumber,
          /**
           * Acquired windows whose head was not one proven green before the wait, and their hold: a rebase moved it, or none
           * was proven (a plan-only or push land). `--no-ci` calls and calls that said nothing are not counted.
           */
          headMoved: z.number().int(),
          headMovedHoldMinutes: z.number(),
          /** pull request CI runs per merged lead branch that has a stored run, null when no merged window is such a lead's */
          ciRunsPerMerge: nullableNumber,
          /** the calls a `factory land` step refused, by step */
          refusedBy: z.record(z.string(), z.number().int()),
          /**
           * The `merged` calls by the stored `MergeWindow.ci`; `unknown` stored none (a merge on its head's own CI says
           * nothing)
           */
          mergedBy: z.record(z.string(), z.number().int()),
        }),
        /** the lead time of the project's Issues in `lead` */
        leadTime: z.strictObject({
          closed: z.number().int(),
          wallSeconds: z.number(),
          split: LeadSplit,
        }),
        /**
         * `closedIssues`, `check.run` and the `ci` head figures for up to three windows before this one, each as long as
         * the asked one, newest first. Read from the stored rows at every read; a window the counting epoch cuts starts at
         * it, one before it is left out, and CI runs older than the ledger's 30 days are gone
         */
        history: z
          .array(
            z.strictObject({
              from: z.string(),
              to: z.string(),
              closedIssues: z.number().int(),
              checkRuns: z.number().int(),
              checkP50Ms: nullableNumber,
              checkP90Ms: nullableNumber,
              heads: z.number().int(),
              headP50Minutes: nullableNumber,
              headP90Minutes: nullableNumber,
              reruns: z.number().int(),
            }),
          )
          .max(SCORECARD_HISTORY_WINDOWS),
      }),
    ),
    /**
     * The hosted runners every repo shares, from the jobs of the CI ledger's runs that ended or were running in the window.
     * Counted from when each job started and completed, over the finished runs whose jobs were read (a lower figure while
     * a run is still going or the ledger works off its backlog). Only
     * time with at least one hosted job running is counted. `capJobs` is the setting `FACTORY_CI_CAP_JOBS` (default 40):
     * GitHub's API does not say what the account's plan allows. `macos` counts the macOS jobs against their own limit,
     * which lies inside the other one.
     */
    runners: z.strictObject({
      /** hosted runs whose jobs were read and overlap the window */
      runs: z.number().int(),
      /** the most hosted jobs running at once, and the 90th percentile over the time any ran */
      peak: z.number().int(),
      p90: nullableNumber,
      capJobs: z.number().int(),
      /** minutes with `capJobs` or more hosted jobs running */
      minutesAtCap: z.number(),
      macos: z.strictObject({ peak: z.number().int(), capJobs: z.number().int(), minutesAtCap: z.number() }),
      /** the longest wait of one job of a run for a hosted runner, over all repos, at the median and 90th percentile; null when none was read */
      waitP50Minutes: nullableNumber,
      waitP90Minutes: nullableNumber,
    }),
    /**
     * The deploys that ended in the window, by UTC day, from `data/deploys.log` (empty where the server has no such log): how
     * many ran, how many restarted the server, how many found their commit live and restarted nothing, how many ended red, and
     * the seconds the server was unreachable (from stopping the old process to `/health` at the new sha, `scripts/deploy.sh`).
     * `unreadable` is true when the deploy log could not be read: `days` is then empty and says nothing.
     */
    deploys: z.strictObject({
      days: z.array(
        z.strictObject({
          day: z.string(),
          deploys: z.number().int(),
          restarts: z.number().int(),
          skipped: z.number().int(),
          failed: z.number().int(),
          unreachableSeconds: z.number().int(),
          longestSeconds: z.number().int(),
        }),
      ),
      unreadable: z.boolean(),
    }),
    /**
     * The throughput loop's findings (its rows of `loop_findings`), the 50 newest by filing, whatever the window: what each measured
     * before it was filed, the target, the figure read three days after its Issue shipped, and where it stands.
     */
    improvements: z.array(
      z.strictObject({
        id: z.string(),
        project: z.string(),
        /** `failed_run_minutes`, `slot_minutes_per_issue`, `step_peak_mib`, `process_growth_mib`, `queued_minutes`, `tenant_class_mib`, `tenant_growth_mib`, `kept_home_minutes`, `lost_minutes` or `ci_gate_minutes` */
        kpi: z.string(),
        /** a step's tier, a process name, or `*` for the whole project */
        subject: z.string(),
        before: z.number(),
        target: z.number(),
        after: nullableNumber,
        direction: z.enum(['up', 'down']),
        unit: z.string(),
        costMinutes: z.number(),
        /** open, shipped (waiting for its after), moved, flat, worse, dropped or unmeasured */
        status: z.string(),
        /** why a row is `unmeasured` when the read says so (filed before the epoch), else null */
        reason: z.string().nullable(),
        issue: z.string().nullable(),
        filedAt: at,
        shippedAt: at.nullable(),
        afterAt: at.nullable(),
      }),
    ),
  })
  .meta({ id: 'ThroughputModel' })
export type ThroughputModel = z.infer<typeof ThroughputModel>

/** The capacity figures a retro finding can name as its subject, besides the `KPI_KEYS`; all per day or p90. */
export const CAPACITY_FIGURE_KEYS = [
  'closed_per_day',
  'minutes_over_ceiling_per_day',
  'slot_wait_p90_ms',
  'check_minutes_per_issue',
  'ci_p50_minutes',
  'api_blocked_minutes_per_day',
] as const

export const RetroCapacityFigure = z
  .strictObject({
    key: z.enum(CAPACITY_FIGURE_KEYS),
    label: z.string(),
    /** null when nothing was measured (no slot step ran) */
    value: z.number().nullable(),
    unit: z.enum(['count', 'minutes', 'ms']),
  })
  .meta({ id: 'RetroCapacityFigure' })
export type RetroCapacityFigure = z.infer<typeof RetroCapacityFigure>

export const RetroBuildStep = z
  .strictObject({
    /** the step's name as `factory slot run` was given it, a lead's `factory-<n>-<attempt> ` prefix dropped */
    name: z.string(),
    runs: z.number().int(),
    medianMs: z.number(),
    p90Ms: z.number(),
    totalMinutes: z.number(),
  })
  .meta({ id: 'RetroBuildStep' })

export const RetroBuildCiKind = z
  .strictObject({ runs: z.number().int(), p50Minutes: z.number(), p90Minutes: z.number() })
  .meta({ id: 'RetroBuildCiKind' })

export const RetroBuildCi = z
  .strictObject({
    /** finished runs on the default branch (a push) that ended green or red */
    defaultBranch: RetroBuildCiKind.nullable(),
    /** finished runs on pull request heads */
    pullRequest: RetroBuildCiKind.nullable(),
    /** minutes of every run counted */
    totalMinutes: z.number(),
    /** more finished runs were in the window than were read (the newest 300): every figure here covers the newest days only */
    truncated: z.boolean(),
    /** runs that passed on a rerun (a run attempt above 1), as a share of the finished runs; null with no runs */
    flakyShare: z.number().nullable(),
  })
  .meta({ id: 'RetroBuildCi' })

export const RetroBuildRepo = z
  .strictObject({
    repo: z.string(),
    /** Issues closed in the window (any outcome, as `closed_per_day` counts them) */
    closedIssues: z.number().int(),
    check: z.strictObject({
      /** finished test-slot steps (`factory slot run`) */
      runs: z.number().int(),
      /** runs x duration */
      totalMinutes: z.number(),
      /** null with no Issue closed */
      runsPerIssue: z.number().nullable(),
      minutesPerIssue: z.number().nullable(),
      /** minutes spent waiting for a test slot, and the p90 of one wait */
      waitMinutes: z.number(),
      waitP90Ms: z.number().nullable(),
      /** the steps with the most total minutes, at most 5 */
      slowestSteps: z.array(RetroBuildStep),
    }),
    /** null when GitHub could not be read for the repo: it is under `unreadable` */
    ci: RetroBuildCi.nullable(),
    /** check plus CI minutes per closed Issue; null with no Issue closed, or no CI read and no check run */
    minutesPerIssue: z.number().nullable(),
  })
  .meta({ id: 'RetroBuildRepo' })
export type RetroBuildRepo = z.infer<typeof RetroBuildRepo>

/**
 * What it costs to build in each repo over the window (`build` of `GET /v1/retro`): local check minutes from the test-slot
 * step costs and CI from GitHub's finished workflow runs. `repos` is sorted by `minutesPerIssue`, highest first, those
 * without one after, by total minutes. `figures` are the two keys a retro signal may name (`check_minutes_per_issue`,
 * `ci_p50_minutes`), totals over all repos.
 */
export const RetroBuild = z
  .strictObject({
    repos: z.array(RetroBuildRepo),
    /** repos whose CI could not be read (no token, no github.com origin, a timeout, a bad answer), with why */
    unreadable: z.array(z.strictObject({ repo: z.string(), reason: z.string() })),
    figures: z.array(RetroCapacityFigure),
  })
  .meta({ id: 'RetroBuild' })
export type RetroBuild = z.infer<typeof RetroBuild>

/** The one setting to change first, by fixed rules over the figures (`read/capacity-tuning.ts`). */
export const RetroCapacityTune = z
  .strictObject({
    constant: z.enum(['slots']),
    direction: z.enum(['up', 'down']),
    reason: z.string(),
  })
  .meta({ id: 'RetroCapacityTune' })
export type RetroCapacityTune = z.infer<typeof RetroCapacityTune>

export const RetroCapacity = z
  .strictObject({
    figures: z.array(RetroCapacityFigure),
    /** null when nothing is out of range */
    tune: RetroCapacityTune.nullable(),
    loop: CapacityLoopModel,
  })
  .meta({ id: 'RetroCapacity' })
export type RetroCapacity = z.infer<typeof RetroCapacity>

/**
 * The throughput figures of the retro's window (`ThroughputModel` over the same hours, capped at 14 days): where the
 * host's memory went by class, the pressure and swap it ran at, the lead time split, the project scorecard and the
 * improvements with their before and after. Numbers and project names only.
 */
export const RetroThroughput = z
  .strictObject({
    hours: z.number().int(),
    epoch: ThroughputEpoch.nullable(),
    answers: ThroughputAnswers,
    host: ThroughputModel.shape.host.pick({ minutes: true, signals: true, byCause: true }),
    lead: ThroughputModel.shape.lead.omit({ issues: true }),
    project: ThroughputModel.shape.project,
    runners: ThroughputModel.shape.runners,
    improvements: ThroughputModel.shape.improvements,
  })
  .meta({ id: 'RetroThroughput' })
export type RetroThroughput = z.infer<typeof RetroThroughput>

/** One source of waste over the retro's window, in hours: what the factory spent waiting or redoing. */
export const RetroWasteSource = z
  .strictObject({
    source: z.enum(['queue', 'slot_wait', 'stalls', 'refused_ships', 'owner_waits']),
    hours: z.number(),
    /** how many waits, refusals or intervals add up to the hours */
    events: z.number().int(),
    /** the largest part of it, in the factory's words (the queue reason, the stall reason); null when it has no parts */
    largest: z.string().nullable(),
  })
  .meta({ id: 'RetroWasteSource' })
export type RetroWasteSource = z.infer<typeof RetroWasteSource>

/** The queue hours of a drain in the retro's window: a hold on purpose, so shown apart from the waste. */
export const RetroDrain = z
  .strictObject({
    hours: z.number(),
    /** the repos whose Issues were held, by name */
    repos: z.array(z.string()),
  })
  .meta({ id: 'RetroDrain' })
export type RetroDrain = z.infer<typeof RetroDrain>

/**
 * One cap of the owner's that kept Issues queued in the retro's window: what the retro writes
 * under "Owner's settings" and no signal changes.
 */
export const RetroSetting = z
  .strictObject({
    project: z.string(),
    /** the lane whose cap bound; null: the project's `leads` */
    lane: z.string().nullable(),
    /** the cap's number in force now */
    cap: z.number().int(),
    /** the host's sampled minutes in which an Issue was queued for this cap */
    bindingMinutes: z.number(),
    /** the distinct Issues that waited in those minutes */
    issues: z.number().int(),
  })
  .meta({ id: 'RetroSetting' })
export type RetroSetting = z.infer<typeof RetroSetting>

/** The tool calls of the window and how many errored, from the usage side: every lead session, its subagents and the interactive ones. */
export const RetroToolErrors = z.strictObject({
  calls: z.number().int(),
  errors: z.number().int(),
  /** the error kinds (usage-tracker's error_kind; an error with none counts as `other`), most frequent first */
  kinds: z.array(z.strictObject({ kind: z.string(), count: z.number().int() })),
  /** calls and errors per lane, busiest first */
  byLane: z.array(z.strictObject({ lane: z.string(), calls: z.number().int(), errors: z.number().int() })),
})
export type RetroToolErrors = z.infer<typeof RetroToolErrors>

/**
 * What the weekly retro reads, all of it from the event log and the tables (no model): the KPI table with its history, the
 * friction counts, the lead sessions with their transcripts (the CLI reads those: `factory retro`), samples of Issues worth
 * reading, the ledger of the earlier retro signals and the capacity loop's figures with the one setting to change.
 */
export const RetroModel = z
  .strictObject({
    at,
    days: z.number().int(),
    window: z.strictObject({ from: at, to: at }),
    kpis: KpiModel,
    friction: FrictionModel,
    sessions: z.array(RetroSession),
    /** the main checkouts of the projects that are not work: where the owner's sittings count; empty for the read token */
    checkouts: z.array(z.strictObject({ name: z.string(), repo: z.string() })),
    samples: z.strictObject({
      regressed: z.array(RetroSample),
      stalled: z.array(RetroSample),
      slowest: z.array(RetroSample),
      refused: z.array(RetroSample),
      dropped: z.array(RetroSample),
    }),
    ledger: z.array(RetroLedgerEntry),
    /** the owner's verdict notes and annotations of the window */
    taste: RetroTaste,
    /** the capacity loop over the window; null when the server holds no capacity settings */
    capacity: RetroCapacity.nullable(),
    /** what each repo's local checks and CI cost over the window */
    build: RetroBuild,
    /** the tool calls of the window and their errors from the usage side; null when the usage view is not in this database */
    toolErrors: RetroToolErrors.nullable(),
    /** where the host's memory and the leads' hours went over the window */
    throughput: RetroThroughput,
    /** the owner's caps that held Issues back, the most binding minutes first */
    settings: z.array(RetroSetting),
    /** the five sources of waste in hours, largest first: the first three are what the Report leads with */
    waste: z.array(RetroWasteSource),
    /** the queued hours of a drain, left out of `waste` */
    drain: RetroDrain,
    /** each model worker's answers over the judges' window, with the newest five that did not stand and the path of its prompt */
    workers: z.array(RetroWorker),
    /** the fewest decided answers a worker needs to be ranked (`THRESHOLDS.judges.minAnswers`) */
    workersMinAnswers: z.number().int(),
    /** the days of answers `workers` reads (`THRESHOLDS.judges.windowDays`) */
    workersDays: z.number().int(),
  })
  .meta({ id: 'RetroModel' })
export type RetroModel = z.infer<typeof RetroModel>

// -- pulse ---------------------------------------------------------------------------------------------------------------

/** The five states an open Issue stands in on the Pulse; each Issue is in exactly one. */
export const PULSE_STATES = ['running', 'proving', 'waiting', 'ready', 'held'] as const
export type PulseState = (typeof PULSE_STATES)[number]

/** Why an Issue is held on purpose, the kinds the Pulse lists and the stale waits judge: the queue or its project drains, a filed date, a gate outside the chain, another Issue, or its plan is paused or later. */
export const HOLD_KINDS = ['drain', 'date', 'gate', 'chain', 'plan_paused', 'plan_later'] as const
export type HoldKind = (typeof HOLD_KINDS)[number]

const HELD_KINDS: ReadonlySet<string> = new Set<HoldKind>(HOLD_KINDS)
export const isHoldKind = (kind: string | null | undefined): kind is HoldKind => HELD_KINDS.has(kind ?? '')

/**
 * The one state an open Issue is in: an agent works on it, it is shipped and watched, it waits, only capacity keeps it, or
 * it is held on purpose. `queueKind` is its primary hold (`queueHoldsOf`), else its queue reason.
 */
export const pulseStateOf = (issue: { state: string; queueKind: string | null }): PulseState => {
  if (issue.state === 'watching') return 'proving'
  // the trend's `withLead` series counts these two states together
  if ((WITH_LEAD_TREND_STATES as readonly string[]).includes(issue.state)) return 'running'
  if (issue.state === 'waiting') return 'waiting'
  // ready is `canStart`: only the host, an account or the pace of starts keeps it (`NOW_CAN_START`)
  return issue.queueKind !== null && isQueueKind(issue.queueKind) && !NOW_CAN_START[issue.queueKind] ? 'held' : 'ready'
}

/** An agent has it: it works, or the change is shipped and watched. */
export const hasAgent = (state: PulseState): boolean => state === 'running' || state === 'proving'

/** The stored reason an open Issue stands under in its Pulse state: what `?reason=` names on the Console's Work screen. */
export const pulseReasonOf = (issue: {
  state: string
  waitReason: string | null
  queueKind: string | null
}): string => {
  const state = pulseStateOf(issue)
  if (hasAgent(state)) return issue.state
  if (state === 'waiting') return issue.waitReason ?? 'unknown'
  return issue.queueKind ?? (issue.state === 'settling' ? 'settling' : 'none')
}

/** A reading older than this makes the Pulse stale. */
export const PULSE_STALE_MS = 5 * 60_000

/** One Issue the factory holds on purpose: who set it, since when and what ends it. */
export const PulseHold = z
  .strictObject({
    issue: IssueRef,
    kind: z.enum(HOLD_KINDS),
    since: at,
    /** a drain's or a plan hold's setter; null for a drain set before the factory recorded it, and for every other kind (nobody sets those) */
    setBy: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
    /** a drain's reason; null otherwise */
    reason: z.string().nullable(),
    /** a drain's project; null for the whole queue and for every other kind */
    project: z.string().nullable(),
    /** the command that lifts it: a drain's release, an owner gate's answer; null for every other kind */
    release: z.string().nullable(),
    /** a date hold's date, or the date a drain's setter gave for its end: the clock ends it; null for every other kind and for a drain with no end */
    until: at.nullable(),
    /** a chain hold's blocker: the Issue it waits for; null for every other kind and when the blocker is not named */
    after: IssueRef.nullable(),
  })
  .meta({ id: 'PulseHold' })
export type PulseHold = z.infer<typeof PulseHold>

/** One open Issue's wait or hold, for "the three oldest". */
export const PulseOldest = z
  .strictObject({
    issue: IssueRef,
    state: z.enum(['waiting', 'held']),
    /** the stored reason: a wait kind or a queue reason */
    reason: z.string(),
    /** the reason in the words a screen shows */
    word: z.string(),
    since: at,
  })
  .meta({ id: 'PulseOldest' })

export const PulseStateCount = z
  .strictObject({
    count: z.number().int().min(0),
    issues: z.array(IssueRef),
    /** per stored reason (a wait kind, a queue reason, `settling`, `none`); empty for running and proving */
    reasons: z.record(z.string(), z.number().int().min(0)),
  })
  .meta({ id: 'PulseStateCount' })

export const PulseException = z
  .strictObject({
    kind: z.enum(['stalled', 'red']),
    issue: IssueRef.nullable(),
    project: z.string().nullable(),
    words: z.string(),
  })
  .meta({ id: 'PulseException' })
export type PulseException = z.infer<typeof PulseException>

/** One paused product: nothing starts there but security fixes; `words` is the sentence a screen and the letter show. */
export const PulsePause = z
  .strictObject({
    project: z.string(),
    since: at,
    by: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
    /** open Issues of the project not started */
    waiting: z.number().int().min(0),
    words: z.string(),
  })
  .meta({ id: 'PulsePause' })
export type PulsePause = z.infer<typeof PulsePause>

/** One resource's evidence: a sentence and the figures it rests on (null: unread). */
export const PulseEvidence = z
  .strictObject({
    reason: z.string(),
    words: z.string(),
    figures: z.record(z.string(), z.number().nullable()),
  })
  .meta({ id: 'PulseEvidence' })
export type PulseEvidence = z.infer<typeof PulseEvidence>

export const PulseModel = z
  .strictObject({
    at,
    /** the factory in one sentence, with the segments a screen links */
    headline: Headline,
    /** the days of planned supply per product and in all (`horizon.ts`) */
    horizon: HorizonFigures,
    /** the runway the headline's part was built from (`read runway`), so one screen reads one figure */
    runway: RunwayModel,
    /** true when the newest host reading is older than 5 minutes (or there is none): the figures are not current */
    stale: z.boolean(),
    readingAt: at.nullable(),
    flow: z.strictObject({
      shippedLastHour: z.number().int().min(0),
      /** the median hour of the last 7 days (168 hourly counts) */
      medianHour: z.number().min(0),
      shippedLast24h: z.number().int().min(0),
      /** hours since the newest ship in the last 7 days (0: one in the last hour); null: none in 7 days */
      hoursSinceShip: z.number().int().min(0).nullable(),
      pace: z.enum(['above', 'under', 'level', 'idle']),
      /** "above recent pace", "under recent pace", "at recent pace" or "nothing shipped for 5 h while ready work waits", with the figures */
      line: z.string(),
      /** the strongest rising queue reason (test wait, load); null when none rises */
      trend: z.strictObject({ reason: z.enum(['tests', 'load']), words: z.string(), ratio: z.number() }).nullable(),
    }),
    exceptions: z.array(PulseException),
    /** the paused products; a work project is left out for a reader that may not read it */
    paused: z.array(PulsePause),
    states: z.strictObject({
      running: PulseStateCount,
      proving: PulseStateCount,
      waiting: PulseStateCount,
      ready: PulseStateCount,
      held: PulseStateCount,
    }),
    /** the three oldest waits or holds, oldest first */
    oldest: z.array(PulseOldest).max(3),
    holds: z.array(PulseHold),
    /** what holds the factory back this minute, the judgement of `GET /v1/limit`; null: none stored or not read */
    limit: NowLimit.nullable(),
    /** per admission rule that holds a queued Issue, how many it holds as their first reason and in all, in the order of the rules */
    reasonCounts: z.array(z.strictObject({ kind: z.string(), first: z.number().int(), any: z.number().int() })),
    /** the resources with figures that are not the limit */
    notLimits: z.array(PulseEvidence),
  })
  .meta({ id: 'PulseModel' })
export type PulseModel = z.infer<typeof PulseModel>

// -- stale waits ---------------------------------------------------------------------------------------------------------

/** A wait or hold counts as stale once it has run this long and no act touched the Issue in that time. */
export const STALE_WAIT_HOURS = 72

/** What a stale wait waits on: a queue switch or drain, a clock, an owner gate (Decision, Errand, Spec, artifact review), another Issue, a reviewer, a pause, a stall. */
export const STALE_WAIT_KINDS = ['drain', 'timer', 'gate', 'dependency', 'review', 'paused', 'stalled'] as const
export type StaleWaitKind = (typeof STALE_WAIT_KINDS)[number]

/** Whose act last touched an Issue: an applied event of an actor that is not one of the factory's own loops, a plan's facts amendment, or a new after edge (`edge_added`). */
export const StaleWaitAct = z.strictObject({ at, actor: z.string(), kind: z.string() }).meta({ id: 'StaleWaitAct' })

/** One Issue whose wait has run `hours` with no act. A work repo (read token) has its repo, project and root left out. */
export const StaleWaitEntry = z
  .strictObject({
    issue: IssueRef,
    repo: z.string(),
    project: z.string(),
    kind: z.enum(STALE_WAIT_KINDS),
    /** what the wait names: the blocking Issue(s), the gate's id, the time it waits for; null when it names none and for a work repo */
    root: z.string().nullable(),
    /** who set the wait or switch, as the log or the switch records it; `none` when nobody is recorded */
    setter: z.string(),
    since: at,
    hours: z.number().int().min(0),
    /** the newest act on the Issue; null when none is recorded */
    lastAct: StaleWaitAct.nullable(),
  })
  .meta({ id: 'StaleWaitEntry' })
export type StaleWaitEntry = z.infer<typeof StaleWaitEntry>

/** The entries of one project, kind and setter: "weatherorb review x3 since 22 Nov, setter lead". */
export const StaleWaitGroup = z
  .strictObject({
    project: z.string(),
    kind: z.enum(STALE_WAIT_KINDS),
    setter: z.string(),
    count: z.number().int().min(1),
    /** the oldest wait of the group */
    since: at,
    words: z.string(),
  })
  .meta({ id: 'StaleWaitGroup' })
export type StaleWaitGroup = z.infer<typeof StaleWaitGroup>

/**
 * The Issues that would be stale but end by themselves or were stopped on purpose: a queue or project drain, a timer,
 * date or date gate still ahead, a pause of the Issue or its plan, or edges whose every blocker is open and not stale
 * itself. They are in no `count`, `entries` or `groups`; `timer` also covers a date gate.
 */
export const StaleWaitParked = z
  .strictObject({
    count: z.number().int().min(0),
    /** largest first */
    byKind: z.array(z.strictObject({ kind: z.enum(STALE_WAIT_KINDS), count: z.number().int().min(1) })),
  })
  .meta({ id: 'StaleWaitParked' })
export type StaleWaitParked = z.infer<typeof StaleWaitParked>

/** The Issues held or waiting for `thresholdHours` or more with no act touching them in that time (`read/stale-waits.ts`). */
export const StaleWaitsModel = z
  .strictObject({
    at,
    thresholdHours: z.number().int(),
    /** false: the capacity use case gave no queue reasons, so held Issues are unknown and `count` is short of them */
    queueRead: z.boolean(),
    count: z.number().int().min(0),
    parked: StaleWaitParked,
    /** largest first */
    groups: z.array(StaleWaitGroup),
    /** the oldest wait first */
    entries: z.array(StaleWaitEntry),
  })
  .meta({ id: 'StaleWaitsModel' })
export type StaleWaitsModel = z.infer<typeof StaleWaitsModel>

// -- team ----------------------------------------------------------------------------------------------------------------

/** `warm`: it has logged a shift and none runs; `restarting` is the runtime's word, which no fact of the record gives yet. */
export const TEAM_MEMBER_STATES = ['warm', 'in_shift', 'restarting', 'paused', 'parked'] as const
export type TeamMemberState = (typeof TEAM_MEMBER_STATES)[number]

/** The share of shifts that ended `nothing` above which a member's wake rule is too loose. */
export const TEAM_IDLE_SHARE_MAX = 0.5

export const TeamLine = z
  .strictObject({
    at,
    /** the writer's own words, as `line` is: null for the read token */
    shift: z.string().nullable(),
    endState: z.enum(TEAM_END_STATES),
    line: z.string().nullable(),
    /** the read token gets the entries that are Issue ids */
    issues: z.array(z.string()),
  })
  .meta({ id: 'TeamLine' })

export const TeamOpenReferral = z
  .strictObject({
    referral: z.string(),
    from: z.string(),
    /** `about` and `ask` are null for the read token */
    about: z.string().nullable(),
    ask: z.string().nullable(),
    at,
    by: at,
    overdue: z.boolean(),
  })
  .meta({ id: 'TeamOpenReferral' })

/** How far back a member's acts are counted, and so how long after one it can show as undone. */
export const TEAM_ACT_WINDOW_MS = 86_400_000

export const TEAM_ACT_WORDS = ['note', 'amend', 'seat', 'prio'] as const

export const TeamReversedAct = z
  .strictObject({
    issue: z.string(),
    act: z.enum(TEAM_ACT_WORDS),
    at,
    /** the actor of the later event that undid it */
    by: z.string(),
    reversedAt: at,
  })
  .meta({ id: 'TeamReversedAct' })

export const TeamLibraryLag = z
  .strictObject({
    library: z.string(),
    npm: z.string().nullable(),
    tag: z.string().nullable(),
    commitsPast: z.number().int().min(0),
    /** changes waiting for a release */
    fragments: z.number().int().min(0),
    /** whole days a change has waited for a release; 0 with none waiting */
    lagDays: z.number().int().min(0),
  })
  .meta({ id: 'TeamLibraryLag' })

const TeamLandingFigure = z.strictObject({
  /** null: no change landed */
  ciMinutesPerChange: z.number().min(0).nullable(),
  /** minutes the default branch was red */
  redMinutes: z.number().min(0),
})

/** The one figure a member's charter names. */
export const TeamFigure = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('stale_waits'),
      count: z.number().int().min(0),
      /** false: held Issues are unread, so `count` is short of them */
      queueRead: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal('basalt_drift'),
      /** the stored run the figures are of */
      at,
      libraries: z.array(TeamLibraryLag),
      waiversWithoutUpstream: z.number().int().min(0),
    }),
    z.strictObject({
      kind: z.literal('step_waits'),
      /** minutes steps waited on the mini in the last 24 hours, the Apple slot apart; null: unread */
      minutes: z.number().int().min(0).nullable(),
      /** the same of the 24 hours before */
      before: z.number().int().min(0).nullable(),
      /**
       * the member's figure: the landing rules over the repos with a batch or a cadence, the last 24 hours; null: unread.
       * The kind and `minutes`, `before` are what an open page still reads.
       */
      landing: z
        .strictObject({ ...TeamLandingFigure.shape, before: TeamLandingFigure })
        .nullable()
        .optional(),
    }),
  ])
  .meta({ id: 'TeamFigure' })
export type TeamFigure = z.infer<typeof TeamFigure>

export const TeamMemberView = z
  .strictObject({
    member: z.string(),
    /** null: it has never had a shift */
    state: z.enum(TEAM_MEMBER_STATES).nullable(),
    /** the stop that holds it, its own or the whole team's; `reason` is null for the read token */
    pause: z.strictObject({ by: z.string(), at, reason: z.string().nullable() }).nullable(),
    lastLine: TeamLine.nullable(),
    shiftsToday: z.number().int().min(0),
    /** when the shift that spent the day's cap began; null while the cap holds */
    capHitAt: at.nullable(),
    wakesToday: z.strictObject({
      queued: z.number().int().min(0),
      folded: z.number().int().min(0),
      capped: z.number().int().min(0),
    }),
    /** closed shifts of the last 7 days and those that ended `nothing` */
    idle: z.strictObject({
      shifts: z.number().int().min(0),
      nothing: z.number().int().min(0),
      /** null with no closed shift */
      share: z.number().min(0).max(1).nullable(),
      tooLoose: z.boolean(),
    }),
    /** the referrals open to it, oldest first */
    referrals: z.array(TeamOpenReferral),
    /** its notes, amends, seats and priorities of the last 24 hours, and those someone else undid since */
    acts: z.strictObject({ total: z.number().int().min(0), reversed: z.array(TeamReversedAct) }),
    /** null: nothing stores it yet */
    figure: TeamFigure.nullable(),
    /** list dollars of the host-local day and week (Monday start); null when the usage record cannot be read */
    listDollars: z.strictObject({ today: z.number().nullable(), week: z.number().nullable() }),
  })
  .meta({ id: 'TeamMemberView' })
export type TeamMemberView = z.infer<typeof TeamMemberView>

/** Every member of the team as the record and the log show it (`GET /v1/team`): facts, never a score. */
export const TeamModel = z
  .strictObject({
    at,
    /** shifts a member may begin in one host-local day; null when the server has none */
    cap: z.number().int().min(1).nullable(),
    members: z.array(TeamMemberView),
  })
  .meta({ id: 'TeamModel' })
export type TeamModel = z.infer<typeof TeamModel>

// -- letter --------------------------------------------------------------------------------------------------------------

/** The owner's daily letter (`GET /v1/letter`): the text built that morning; `sentAt` null until the ntfy line took it, `openedAt` null until he first opened the Console by its link (a read of the push on the lock screen is not logged). */
export const LetterModel = z
  .strictObject({
    /** null before the first letter, or on a day with none */
    letter: z
      .strictObject({ day: z.iso.date(), at, sentAt: at.nullable(), openedAt: at.nullable(), text: z.string() })
      .nullable(),
  })
  .meta({ id: 'LetterModel' })
export type LetterModel = z.infer<typeof LetterModel>

export const LetterQuery = z.object({
  day: z.iso.date().optional().describe('a host-local day, YYYY-MM-DD; default: the newest letter'),
})

// -- packet --------------------------------------------------------------------------------------------------------------

/** What a member's packet may be, in tokens estimated at 4 characters each. */
export const PACKET_TOKEN_CAP = 8_300
/** The Basalt Maintainer's is smaller: its subject is narrower. */
export const BASALT_PACKET_TOKEN_CAP = 6_000
export const THROUGHPUT_PACKET_TOKEN_CAP = 6_900

export const PacketSectionInfo = z
  .strictObject({
    n: z.number().int().min(1),
    title: z.string(),
    cap: z.number().int(),
    tokens: z.number().int(),
    /** entries left out because the section reached its cap */
    cut: z.number().int().min(0),
  })
  .meta({ id: 'PacketSectionInfo' })
export type PacketSectionInfo = z.infer<typeof PacketSectionInfo>

/** A team member's summary for one shift (`GET /v1/packet/:member`): facts only, as the Markdown text it reads. */
export const PacketModel = z
  .strictObject({
    at,
    member: z.string(),
    /** the running shift's number, else the next one's */
    shift: z.string(),
    /** where "since your last shift" begins */
    since: at,
    tokens: z.number().int(),
    cap: z.number().int(),
    sections: z.array(PacketSectionInfo),
    text: z.string(),
  })
  .meta({ id: 'PacketModel' })
export type PacketModel = z.infer<typeof PacketModel>

export const PacketQuery = z.object({
  since: z
    .string()
    .max(40)
    .optional()
    .describe(
      "an earlier shift's number or an ISO instant with its offset; default: the start of the last closed shift, else 24 hours ago",
    ),
})

// -- ready ----------------------------------------------------------------------------------------------------------------

export const ReadyQuery = z.object({
  /** a plan: `<project>/<plan>`, or the plan's own name */
  plan: z.string().min(1).max(200).optional(),
  repo: z.string().min(1).max(200).optional(),
  product: z.string().min(1).max(200).optional(),
  /** every waiting Issue with its root, and the critical path */
  explain: z.enum(['true']).optional(),
})
export type ReadyQuery = z.infer<typeof ReadyQuery>

const ReadyClassCounts = z.strictObject({
  work: z.number().int().min(0),
  gate: z.number().int().min(0),
  owner: z.number().int().min(0),
  held: z.number().int().min(0),
  stranded: z.number().int().min(0),
})

export const ReadyIssue = z.strictObject({
  issue: z.string(),
  /** the plan row's key; null for an Issue no row filed */
  key: z.string().nullable(),
  repo: z.string().nullable(),
  title: z.string(),
  short: z.string(),
})
export type ReadyIssue = z.infer<typeof ReadyIssue>

/** The gate a root is. */
const ReadyGate = z.strictObject({ kind: z.string(), ref: z.string().nullable(), nextCheck: z.string().nullable() })

export const ReadyRoot = z.strictObject({
  /** an Issue's id, `row:<project>:<key>`, or `cycle:<first node>` */
  ref: z.string(),
  class: z.enum(READY_CLASSES),
  key: z.string().nullable(),
  repo: z.string().nullable(),
  title: z.string(),
  short: z.string(),
  /** why it is the root, in words built in code */
  why: z.string(),
  gate: ReadyGate.nullable(),
  /** since when it stands; null for a plan row and a cycle */
  since: z.string().nullable(),
  /** the waiting Issues whose root this is, the root itself among them when it waits: their number adds up to `counts.waiting` */
  issues: z.array(z.string()),
  /** the waiting plan rows behind it, not yet filed, as `project:key` */
  rows: z.array(z.string()),
})
export type ReadyRoot = z.infer<typeof ReadyRoot>

export const ReadyModel = z
  .strictObject({
    at,
    /** false: the capacity read gave no queue reasons, so a held Issue may read as ready */
    queueRead: z.boolean(),
    counts: z.strictObject({
      ready: z.number().int().min(0),
      running: z.number().int().min(0),
      /** open Issues that are neither: the Pulse's waiting and held */
      waiting: z.number().int().min(0),
      classes: ReadyClassCounts,
    }),
    /** in queue order */
    ready: z.array(ReadyIssue),
    /** with `explain`: grouped by root, the one that holds the most first */
    roots: z.array(ReadyRoot).optional(),
    /** with `explain`: each cycle of waits, as the nodes in order */
    cycles: z.array(z.array(z.string())).optional(),
    /** with `explain`: the longest chain of open waits, its root first; empty when nothing waits on another */
    criticalPath: z.array(z.string()).optional(),
  })
  .meta({ id: 'ReadyModel' })
export type ReadyModel = z.infer<typeof ReadyModel>

// -- plan graph -----------------------------------------------------------------------------------------------------------

export const PLAN_EDGE_KINDS = ['after', 'needs', 'follows', 'supersedes'] as const
export type PlanEdgeKind = (typeof PLAN_EDGE_KINDS)[number]
export const PLAN_GATE_KINDS = ['date', 'release', 'owner', 'pr'] as const
export type PlanGateKind = (typeof PLAN_GATE_KINDS)[number]

export const PlanGraphQuery = z.object({
  /** `<project>/<plan>` */
  plan: z
    .string()
    .max(200)
    .regex(/^[^/]+\/[^/]+$/, 'a plan like software-factory/demo'),
})

/** `GET /v1/plan-roadmap`: without `plan` the whole roadmap, with it that one plan, a finished one however old. */
export const PlanRoadmapQuery = z.object({
  plan: PlanGraphQuery.shape.plan.optional(),
  /** absent: full */
  view: z.enum(['full', 'short']).optional(),
})

export const PlanGraphNode = z.strictObject({
  /** an Issue's id, or `row:<project>:<key>` for a plan row not yet filed */
  id: z.string(),
  /** the plan row's key; null for an Issue filed into the plan without a row */
  key: z.string().nullable(),
  repo: z.string(),
  title: z.string(),
  short: z.string(),
  issue: z.number().int().nullable(),
  /** the Issue's state; `row` for a row not yet filed */
  state: z.string(),
  closed: z.boolean(),
  /** how a closed Issue closed */
  outcome: z.string().nullable(),
  /** when a closed Issue closed; null for an open one and for a row done with no Issue */
  closedAt: z.string().nullable().describe('an ISO timestamp'),
  /** the lead's seat, or the one the row asks for; null with none known */
  seat: z.strictObject({ tier: z.string(), effort: z.string().nullable() }).nullable(),
  /** the root class of a node that waits (`read ready`) and why; null for one that is closed, running or ready */
  root: z
    .strictObject({
      class: z.enum(READY_CLASSES),
      why: z.string(),
      /** the node that waits on nothing in the graph, `cycle:<node>`, or `hidden` for one the reader may not see */
      ref: z.string(),
      since: z.string().nullable().describe('an ISO timestamp'),
      /** set when the root is a gate or an owner gate */
      gate: ReadyGate.nullable(),
    })
    .nullable(),
  /** the gates not yet passed */
  gates: z.array(z.enum(PLAN_GATE_KINDS)),
  /** the median working minutes of its seat's tier over the last 7 days; 1 for every node when there is no figure */
  minutes: z.number().min(0),
})
export type PlanGraphNode = z.infer<typeof PlanGraphNode>

export const PlanGraphEdge = z.strictObject({
  /** the blocker: a node's id, or an Issue or row outside the plan */
  from: z.string(),
  /** the node that comes after it */
  to: z.string(),
  kind: z.enum(PLAN_EDGE_KINDS),
  days: z.number().int().nullable(),
  /** broken: the blocker closed without shipping and the edge needs it shipped */
  held: z.boolean(),
  /** it holds nothing any more */
  satisfied: z.boolean(),
})
export type PlanGraphEdge = z.infer<typeof PlanGraphEdge>

export const PlanGraphModel = z
  .strictObject({
    at,
    plan: z.string(),
    nodes: z.array(PlanGraphNode),
    edges: z.array(PlanGraphEdge),
    /** the plan.md's chunks: chunk name to row-key segments; empty when it names none (a segment no entry names is its own chunk) */
    chunks: z.record(z.string(), z.array(z.string())),
    /** the longest remaining chain by working minutes, its first node to run first; empty when no open node waits for another */
    critical: z.array(z.string()),
  })
  .meta({ id: 'PlanGraphModel' })
export type PlanGraphModel = z.infer<typeof PlanGraphModel>

// -- a plan's words ------------------------------------------------------------------------------------------------------

/** The most lines of each list `read plan-words` answers with. */
export const PLAN_WORDS_MAX = 100

export const PlanWordsQuery = PlanGraphQuery
export type PlanWordsQuery = z.infer<typeof PlanWordsQuery>

/** One entry of `decided` in plan.md, word for word, with the message of his that has these words, if one does. */
export const PlanSaid = z.strictObject({
  date: z.string(),
  words: z.string(),
  message: z.strictObject({ thread: z.number().int(), n: z.number().int() }).nullable(),
})
export type PlanSaid = z.infer<typeof PlanSaid>

/** One choice made for him: stated on the ship of an Issue of the plan, or a sentence of a row's `decided`. */
export const PlanChoice = z.strictObject({
  choice: z.string(),
  /** how to take it back, as its lead wrote; null: nobody wrote one */
  revert: z.string().nullable(),
  /** the Issue that stated it, else the Issue the row was filed as; null: a row not filed yet */
  issue: z.string().nullable(),
  /** the plan row whose `decided` holds it; null: stated on a ship */
  row: z.string().nullable(),
  /** when it was stated; null for a row's sentence */
  statedAt: at.nullable(),
  /** the message that asks to undo it: its id and words; the same id again is the same message */
  undo: z.strictObject({ id: z.string(), text: z.string() }),
  /** that message is stored */
  asked: z.boolean(),
  /** the shipped Issue the chat's agent filed after that message; null: none yet */
  takenBackIn: z.string().nullable(),
})
export type PlanChoice = z.infer<typeof PlanChoice>

export const PlanWordsModel = z
  .strictObject({
    at,
    plan: z.string(),
    said: z.array(PlanSaid),
    saidHidden: z.number().int().min(0),
    decided: z.array(PlanChoice),
    decidedHidden: z.number().int().min(0),
  })
  .meta({ id: 'PlanWordsModel' })
export type PlanWordsModel = z.infer<typeof PlanWordsModel>
