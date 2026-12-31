import * as z from 'zod'
import { Filer } from './filer.ts'
import { Question } from './question.ts'
import { ShipShown } from './quality.ts'
import { WaitCause } from './wait-cause.ts'
import { LeadSeat } from './roles.ts'
import { OrderedBy } from './ordered-by.ts'
import { SEEN_BY } from './seen-by.ts'
import { ISSUE_STATES } from './vocab.ts'
import { Standing, WorkCounts } from './work-words.ts'

/**
 * The read API (`/v1`): a projection of what the factory holds, shaped for people, and the change stream. Existing clients
 * (Hermes, Iris, the Herdr board, agw) read these shapes, so within `/v1` a field is only ever added. The schemas are
 * deliberately not strict: an older client ignores a field it does not know.
 *
 * Mapping to the language (`docs/language.md`): an **ask** is what waits on the owner that is a Decision or an artifact
 * awaiting a verdict; the **human queue** is the open Errands; a **session** is one lead attempt, its id the lead key
 * `lead-<n>-<attempt>`; an Issue is `issue_<n>`, with the number kept as `id` and the full id as `ref`.
 */

export const READ_API_VERSION = 'v1'

const iso = z.string()

/** Legacy session words; `dead` is a session whose process ended (a waiting lead's is ended and started again), `walled` one stopped at its account's limit. */
export const READ_SESSION_STATES = [
  'starting',
  'working',
  'idle',
  'waiting',
  'walled',
  'blocked',
  'stuck',
  'dead',
] as const

export const ReadInsights = z
  .object({
    startedAt: iso,
    endedAt: iso.nullable(),
    elapsedMs: z.number().int(),
    /** time a turn was open, summed over an Issue's attempts */
    workingMs: z.number().int(),
    turns: z.number().int(),
    /** null: the usage data does not count tool calls yet (a count, never a guess) */
    toolCalls: z.number().int().nullable(),
    /** the sessions the lead's subagents ran as, joined from the usage data */
    subagents: z.number().int(),
    tokens: z.object({
      input: z.number().int(),
      output: z.number().int(),
      cacheRead: z.number().int(),
      cacheWrite: z.number().int(),
    }),
    models: z.array(z.string()),
    /** dollars the usage data priced for the sessions; null while it could not be read */
    cost: z.number().nullable(),
    /** points of the five-hour Max window the sessions used; null while that figure is not read (lists leave it out) */
    windowPoints: z.number().nullable(),
    attempts: z.number().int(),
    /** true while a session is live, its usage rows have not arrived or the usage data could not be read: the figures are a floor */
    partial: z.boolean(),
  })
  .meta({ id: 'ReadInsights' })
export type ReadInsights = z.infer<typeof ReadInsights>

export const ReadTerminal = z
  .object({
    id: z.string().nullable(),
    name: z.string().nullable(),
    space: z.string().nullable(),
    tab: z.string().nullable(),
    workspace: z.string().nullable(),
  })
  .meta({ id: 'ReadTerminal' })
export type ReadTerminal = z.infer<typeof ReadTerminal>

/** An account's reading, on every card that runs on one. */
export const ReadAccountQuota = z
  .object({
    account: z.string(),
    fiveHourUsed: z.number().nullable(),
    weeklyUsed: z.number().nullable(),
    fiveHourResetsAt: iso.nullable(),
    weeklyResetsAt: iso.nullable(),
    exhaustedUntil: iso.nullable(),
    /** false: the account is switched off in the registry (the strip leaves it out); absent: the card list, which holds none */
    enabled: z.boolean().optional(),
    fresh: z.boolean(),
    /** 1-based place in the picker's order for new leads; null: not ranked, or the rank is stale */
    rank: z.number().int().nullable(),
    rankReason: z.string().nullable(),
  })
  .meta({ id: 'ReadAccountQuota' })
export type ReadAccountQuota = z.infer<typeof ReadAccountQuota>

export const ReadIssueCard = z
  .object({
    /** the Issue's number */
    id: z.number().int(),
    /** `issue_<n>` */
    ref: z.string(),
    /** the title as it was filed */
    filedTitle: z.string(),
    /** the filed title in plain words, no ids, never cut */
    title: z.string(),
    /** the change's short name, at most 60 characters: the given one, else made from the title */
    short: z.string(),
    /** one plain sentence on where it stands; null when nothing is known */
    summary: z.string().nullable(),
    /** one plain sentence on what the Issue is for */
    about: z.string().nullable(),
    state: z.enum(ISSUE_STATES),
    /** the count the Issue is in (queued, at work, proving) and its reason (`reasonOf`); null once closed */
    stands: Standing.nullable().optional(),
    /** the wait's name while `waiting` (timer, dependency, decision, review ...) */
    reason: z.string().nullable(),
    outcome: z.string().nullable(),
    repo: z.string(),
    repoName: z.string(),
    /** a work repo's: shown read-only, nothing of its text goes to the read token */
    visible: z.boolean(),
    kind: z.string().nullable(),
    /** triage's size of the work (`small`, `medium`, `large`); null when it judged none */
    size: z.string().nullable(),
    /** an owner gate (`checkpoint: gate`): its Spec waits for the owner's own verdict, never a default, so what is `after` it waits too */
    gate: z.boolean().default(false),
    /** the live lead's key */
    lead: z.string().nullable(),
    account: z.string().nullable(),
    quota: ReadAccountQuota.nullable(),
    insights: ReadInsights,
    createdAt: iso,
    updatedAt: iso,
    closedAt: iso.nullable(),
    /** the Issue holding the repo claim this one waits behind, when it is known */
    heldBy: z.number().int().nullable(),
    waitingOnOwner: z.boolean(),
    /** the seat the Issue asked its lead for; null when it asked for none (the lead role of the table) */
    seat: z
      .object({
        tier: z.string(),
        effort: z.string(),
        role: z.string().nullable(),
        /** the filer's one sentence on why the work needs this seat (`seat.why`); null when none was given */
        why: z.string().nullable(),
        /** the seat asked to be moved up when its lead struggles */
        moveUp: z.boolean(),
      })
      .nullable(),
    /** the seat of the Issue's lead for the badge: what the current attempt started on, else (`planned`) what it will start on; null when neither is known or the Issue is closed with no lead */
    leadSeat: LeadSeat.nullable(),
    /** the resource the Issue was filed in (the repo's `lanes:` cap it); null for none */
    lane: z.string().nullable(),
    /** the loop or team member that filed it (a finder loop's name, or the member's); null for the owner, a plan row, a lead or an alert */
    filedBy: z.string().nullable().default(null),
    /** why a queued or waiting Issue waits, as data; `time` lets a client write `summary` in its own zone. Absent: it waits for nothing, or the queue is unread */
    waitCause: WaitCause.optional(),
  })
  .meta({ id: 'ReadIssueCard' })
export type ReadIssueCard = z.infer<typeof ReadIssueCard>

export const ReadSessionCard = z
  .object({
    /** the lead key `lead-<n>-<attempt>` */
    id: z.string(),
    issue: z.number().int().nullable(),
    issueRef: z.string().nullable(),
    parent: z.string().nullable(),
    role: z.string().nullable(),
    title: z.string(),
    short: z.string(),
    summary: z.string(),
    state: z.enum(READ_SESSION_STATES),
    /** the board's word for `state` */
    status: z.enum(READ_SESSION_STATES),
    wait: z.string().nullable(),
    account: z.string().nullable(),
    quota: ReadAccountQuota.nullable(),
    model: z.string().nullable(),
    /** the profile id of the program the session runs on (`claude-code` when none was recorded) */
    program: z.string(),
    turn: z.number().int(),
    terminal: ReadTerminal.nullable(),
    /** the terminal's address and tab, flat, as the board reads them */
    address: z.string().nullable(),
    tab: z.string().nullable(),
    transcriptPath: z.string().nullable(),
    repo: z.string().nullable(),
    visible: z.boolean(),
    since: iso.nullable(),
    lastActivityAt: iso,
    insights: ReadInsights,
  })
  .meta({ id: 'ReadSessionCard' })
export type ReadSessionCard = z.infer<typeof ReadSessionCard>

export const ReadTimelineLine = z
  .object({
    at: iso,
    kind: z.string(),
    /** plain words of what happened */
    text: z.string(),
    session: z.string().nullable(),
  })
  .meta({ id: 'ReadTimelineLine' })
export type ReadTimelineLine = z.infer<typeof ReadTimelineLine>

export const ReadEvidenceLine = z
  .object({
    kind: z.string(),
    link: z.string().nullable(),
    note: z.string().nullable(),
    at: iso,
  })
  .meta({ id: 'ReadEvidenceLine' })
export type ReadEvidenceLine = z.infer<typeof ReadEvidenceLine>

export const ReadAskLine = z
  .object({
    /** the Decision's id: the Console links `/yours` with it */
    id: z.string(),
    question: z.string(),
    options: z.array(z.string()),
    default: z.string().nullable(),
    answer: z.string().nullable(),
    askedAt: iso,
    /** the lead's recommendation, as it wrote it */
    recommendation: z.string(),
    /** what the lead checked before asking */
    checked: z.string(),
    /** `open` while it waits, `answered`, or `withdrawn` when the Issue stopped waiting for it */
    status: z.enum(['open', 'answered', 'withdrawn']),
    answeredAt: iso.nullable(),
    /** who settled it: policy, judge, default, owner or permission (a standing word); null while open */
    settledBy: z.string().nullable(),
    /** of one settled under a standing word: the day he gave it and his words */
    under: z.strictObject({ given: z.string(), words: z.string() }).optional(),
  })
  .meta({ id: 'ReadAskLine' })
export type ReadAskLine = z.infer<typeof ReadAskLine>

/** One signal that filed or amended the Issue. The first line filed it, the rest amended it. */
export const ReadTriageLine = z
  .object({
    at: iso,
    /** the signal's state once routed: filed, amended, incident or promoted */
    outcome: z.enum(['filed', 'amended', 'incident', 'promoted']),
    title: z.string(),
    text: z.string(),
    /** you, application, infrastructure, github, feedback or factory */
    origin: z.string(),
    /** owner, machine, agent or outside */
    trust: z.string(),
    source: z.string(),
    /** alert, request, feedback or remark */
    kind: z.string(),
    link: z.string().nullable(),
  })
  .meta({ id: 'ReadTriageLine' })
export type ReadTriageLine = z.infer<typeof ReadTriageLine>

/** A note the owner sent to the lead, in full. */
export const ReadNoteLine = z
  .object({
    at: iso,
    text: z.string(),
    /** the lead key it was typed to; null when no lead was running to receive it (the next brief carries it) */
    session: z.string().nullable(),
    /** true once typed into the lead, false while claimed but unconfirmed; null when no delivery exists */
    delivered: z.boolean().nullable(),
    /** when it was typed into the lead; null while it was not */
    typedAt: iso.nullable(),
  })
  .meta({ id: 'ReadNoteLine' })
export type ReadNoteLine = z.infer<typeof ReadNoteLine>

/** A Concept, Spec or Report submitted for the Issue. */
export const ReadArtifactLine = z
  .object({
    /** the Console links `/artifacts/<id>` */
    id: z.string(),
    kind: z.string(),
    title: z.string(),
    revisions: z.number().int(),
    /** the owner's latest verdict word (looks_good, with_notes, changes, no_longer_applies); null while none */
    verdict: z.string().nullable(),
    /** who gave that verdict: `owner`, `factory` for the default after the wait, or `orchestrator`, his delegate; null while none */
    verdictBy: z.enum(['owner', 'factory', 'orchestrator']).nullable().default(null),
    at: iso,
    /** true when another Issue owns it (or none does) and this Issue is only linked to it (`artifact link`) */
    linked: z.boolean().default(false),
  })
  .meta({ id: 'ReadArtifactLine' })
export type ReadArtifactLine = z.infer<typeof ReadArtifactLine>

/** One run of verify while a ship was watched. */
export const ReadCheckLine = z
  .object({
    at: iso,
    /** green, red or blocked */
    result: z.string(),
    /** one line: the failed checks, or that all passed, and that CI was not read where it was not */
    summary: z.string(),
    /** set when the run's CI was not read: the run is not shown as green */
    ciUnread: z.boolean().optional(),
  })
  .meta({ id: 'ReadCheckLine' })
export type ReadCheckLine = z.infer<typeof ReadCheckLine>

/** The watch a ship opened. */
export const ReadWatchLine = z
  .object({
    startedAt: iso,
    windowMs: z.number().int(),
    /** null while it runs */
    answer: z.enum(['passed', 'regressed', 'ended']).nullable(),
    answeredAt: iso.nullable(),
  })
  .meta({ id: 'ReadWatchLine' })
export type ReadWatchLine = z.infer<typeof ReadWatchLine>

/** One call of ship: what the gate said, the commits, the review, the watch it opened and its verify runs. */
export const ReadShipLine = z
  .object({
    at: iso,
    attempt: z.number().int(),
    result: z.enum(['accepted', 'refused']),
    /** why it was refused; null when accepted */
    detail: z.string().nullable(),
    commits: z.array(z.string()),
    review: z.object({ present: z.boolean(), note: z.string().nullable() }),
    /** what the ship states against the acceptance; empty: it stated nothing; null: no record (a ship before this, or a refused one) */
    acceptance: z.array(z.object({ status: z.enum(['met', 'not_met']), text: z.string() })).nullable(),
    /** the Decided lines the accepted ship stored, as given; empty: it stored none (or it was refused) */
    decided: z.array(z.string()),
    /** the Idea lines the accepted ship stored, as given; empty: it stored none (or it was refused) */
    idea: z.array(z.string()),
    /** the ship's one sentence of what there is now (`--result`); absent: none, and for the read token on a work repo's Issue */
    sentence: z.string().optional(),
    /** who can see the change (`SEEN_BY`); absent: not said */
    seenBy: z.enum(SEEN_BY).optional(),
    /** `code`: the factory knew it and the lead said nothing */
    seenByFrom: z.literal('code').optional(),
    watch: ReadWatchLine.nullable(),
    checks: z.array(ReadCheckLine),
  })
  .meta({ id: 'ReadShipLine' })
export type ReadShipLine = z.infer<typeof ReadShipLine>

/** One edge of the chain at an Issue: the other Issue, how the edge is stored and whether it still holds anything back. */
export const ReadEdgeLine = z
  .object({
    /** `issue_<n>` */
    issue: z.string(),
    /** `edge`: a stored `after` edge (what `factory issue replan` edits); `wait`: the Issue's own dependency wait (`defer --after`) */
    via: z.enum(['edge', 'wait']),
    /** the other Issue is not closed */
    open: z.boolean(),
    /** a stored edge the chain already marked met; always false for a wait */
    satisfied: z.boolean(),
    /** a stored edge broken by a blocker that closed without shipping: it still holds, though the other Issue is closed; always false for a wait */
    held: z.boolean(),
  })
  .meta({ id: 'ReadEdgeLine' })
export type ReadEdgeLine = z.infer<typeof ReadEdgeLine>

/** One Errand of an Issue as the desk sees it: whether it still holds the Issue, and when its check last ran and runs next. */
export const ReadErrandLine = z
  .object({
    /** `errand_<uuid>` */
    id: z.string(),
    summary: z.string(),
    state: z.enum(['open', 'closed']),
    raisedAt: iso,
    closedAt: iso.nullable(),
    /** how it ended: done, not_needed, expired, superseded, turned_away or turned_back; null while open */
    closedKind: z.string().nullable(),
    /** the owner answered it instead of doing it: its closedKind is not_needed, and it reads as answered */
    answered: z.boolean(),
    /** the screen let it through to the owner */
    reachedOwner: z.boolean(),
    /** it carries a check (a shell command that exits 0 while the Errand is needed) */
    hasCheck: z.boolean(),
    /** the last run of the check; null before one */
    lastCheckedAt: iso.nullable(),
    /** what the last run said */
    checkNote: z.string().nullable(),
    /** an open Errand with a check: when the desk pass next runs it, at the latest (his return or `factory errand check` runs it sooner); null otherwise */
    nextCheckAt: iso.nullable(),
  })
  .meta({ id: 'ReadErrandLine' })
export type ReadErrandLine = z.infer<typeof ReadErrandLine>

/** One owner gate of an Issue: the question the owner is asked, the answer taken without them and when, and what was answered. */
export const ReadGateLine = z
  .object({
    /** `gate_<n>`, what `factory gate answer` takes */
    id: z.string(),
    question: z.string(),
    default: z.string().nullable(),
    /** when the default is taken; null for a gate with no date */
    by: iso.nullable(),
    /** null while open */
    answer: z.string().nullable(),
    /** owner, orchestrator or factory (the default); null while open */
    answeredBy: z.string().nullable(),
    answeredAt: iso.nullable(),
    note: z.string().nullable(),
  })
  .meta({ id: 'ReadGateLine' })
export type ReadGateLine = z.infer<typeof ReadGateLine>

export const ReadIssueDetail = ReadIssueCard.extend({
  /** the first sentence of the filed `why`; null with none, and always for the read token */
  why: z.string().nullable().default(null),
  /** the filed facts as they stand, amendments included, in filing order; absent with none, and always for the read token */
  facts: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  /** the Issue's owner gates, oldest first; absent with none */
  ownerGates: z.array(ReadGateLine).optional(),
  /** the chat that ordered it, by filing it or landing its plan, and his message; null outside a chat, and always for the read token */
  orderedBy: OrderedBy.nullable().default(null),
  /** who filed it: the calling session and its folder, the plan row or the signal's source; null when the filing said none, and always for the read token */
  filer: Filer.nullable().default(null),
  /** the plan it was filed into, as `<project>/<plan>`; null outside a plan, and always for the read token */
  plan: z.string().nullable().default(null),
  /** that plan's name; absent outside a plan or where none is stored */
  planName: z.string().optional(),
  /** the tier and effort the latest lead actually started on, and the table row it came from (`lead`, `light`, or the filed seat's role; null when unknown); null before one started (or for an older lead) */
  ranOn: z
    .object({
      tier: z.string(),
      effort: z.string(),
      role: z.string().nullable(),
      /** the profile id of the program the lead ran on; `claude-code` for a lead whose start recorded none */
      program: z.string(),
    })
    .nullable(),
  /** how the Issue came to be: the signals routed to it, oldest first; empty for an Issue filed another way */
  triage: z.array(ReadTriageLine),
  /** the owner's notes to the lead, oldest first */
  notes: z.array(ReadNoteLine),
  /** the open Issue fixing the red default branch this Issue's lead was noted of, the latest; `factory land` names it */
  redBranchFix: z.string().nullable().default(null),
  timeline: z.array(ReadTimelineLine),
  evidence: z.array(ReadEvidenceLine),
  asks: z.array(ReadAskLine),
  artifacts: z.array(ReadArtifactLine),
  shipping: z.array(ReadShipLine),
  /** what the last accepted ship shows; null before one */
  shown: ShipShown.nullable().default(null),
  /** the Issue's Errands, oldest first, with when each one's check ran and runs */
  errands: z.array(ReadErrandLine),
  sessions: z.array(ReadSessionCard),
  /** what this Issue waits on (`after`) and the open Issues that wait on it (`before`): the stored edges and the dependency waits, so a blocker is never only a count */
  edges: z.object({ after: z.array(ReadEdgeLine), before: z.array(ReadEdgeLine) }),
  /** what is with the owner now, by the same rules as Needs you: the ids of his open Decisions and the artifact a review wait holds for him (a Spec only once its path passed it to him) */
  atOwner: z
    .object({
      decisions: z.array(z.string()),
      /** the same Decisions as questions, the oldest first */
      questions: z.array(Question).default([]),
      review: z.object({ artifactId: z.string(), kind: z.string(), since: iso }).nullable(),
    })
    .default({ decisions: [], questions: [], review: null }),
}).meta({ id: 'ReadIssueDetail' })
export type ReadIssueDetail = z.infer<typeof ReadIssueDetail>

/** The ids one `GET /v1/issue-set` takes. */
export const ISSUE_SET_MAX = 30

/** `ids`: 1 to 30 Issues, each `N` or `issue_N`, comma-separated. */
export const IssueSetQuery = z.object({
  ids: z
    .string()
    .regex(
      new RegExp(`^(issue_)?[1-9][0-9]*(,(issue_)?[1-9][0-9]*){0,${ISSUE_SET_MAX - 1}}$`),
      `ids are 1 to ${ISSUE_SET_MAX} Issues, comma-separated, each issue_<n> or <n>`,
    ),
})
export type IssueSetQuery = z.infer<typeof IssueSetQuery>

export const ReadIssueSet = z
  .object({
    at: iso,
    /** in the order asked */
    issues: z.array(
      z.object({
        id: z.string(),
        /** as `GET /v1/issues/:id` answers it; null when there is no such Issue */
        issue: ReadIssueDetail.nullable(),
        /** the running lead's last sentence; null with none, and on a work repo's Issue for the read token */
        said: z.object({ words: z.string(), at: iso }).nullable(),
      }),
    ),
  })
  .meta({ id: 'ReadIssueSet' })
export type ReadIssueSet = z.infer<typeof ReadIssueSet>

/** The rows `GET /v1/issues` answers without a `limit`, and the most it takes. */
export const ISSUE_LIST_DEFAULT_LIMIT = 100
export const ISSUE_LIST_MAX_LIMIT = 500

export const ReadIssueCards = z
  .object({
    issues: z.array(ReadIssueCard),
    /** how many Issues the same filters match, before `limit` */
    total: z.number().int().min(0),
    /** how many of them `limit` left out of `issues` */
    omitted: z.number().int().min(0),
  })
  .meta({ id: 'ReadIssueCards' })
export type ReadIssueCards = z.infer<typeof ReadIssueCards>

/** `next` is the `before` of the following page of the newest-first list (an ISO instant); null when there is none. */
export const ReadSessionCards = z
  .object({ sessions: z.array(ReadSessionCard), next: z.string().nullable() })
  .meta({ id: 'ReadSessionCards' })
export type ReadSessionCards = z.infer<typeof ReadSessionCards>

export const ReadOverviewCounts = z
  .object({
    /** the open Issues by the three counts with their reasons: they add up to the open Issues */
    work: WorkCounts,
    /** what is the owner's to act on: the count of the matters of `read yours` (`head.count`), the same number as `read needs` `counts.yours` */
    yours: z.number().int(),
    /** Decisions and artifacts awaiting a verdict; kept one release for installed clients, `yours` replaces it */
    asks: z.number().int(),
    /** open Errands that are not stale; kept one release for installed clients, `yours` replaces it */
    humanQueue: z.number().int(),
    health: z.number().int(),
  })
  .meta({ id: 'ReadOverviewCounts' })
export type ReadOverviewCounts = z.infer<typeof ReadOverviewCounts>

/** An ask or an Errand as the read API words it: `text` is one line cut at a word, `short` and `summary` are plain words without ids. */
export const ReadAsk = z
  .object({
    /** the Decision's, artifact's or Errand's id */
    id: z.string(),
    /** decision, review or errand */
    kind: z.string(),
    source: z.string(),
    /** the Issue's number */
    issue: z.number().int().nullable(),
    issueRef: z.string().nullable(),
    short: z.string(),
    summary: z.string(),
    text: z.string(),
    at: iso,
    /** older than 24 h */
    stale: z.boolean(),
    repo: z.string().nullable(),
    session: z.string().nullable(),
    /** a work repo's: the read token gets it redacted */
    visible: z.boolean(),
  })
  .meta({ id: 'ReadAsk' })
export type ReadAsk = z.infer<typeof ReadAsk>

export const ReadHealthLine = z
  .object({
    id: z.string(),
    kind: z.string(),
    short: z.string(),
    summary: z.string(),
    text: z.string(),
    since: iso.nullable(),
    repo: z.string().nullable(),
    visible: z.boolean(),
  })
  .meta({ id: 'ReadHealthLine' })
export type ReadHealthLine = z.infer<typeof ReadHealthLine>

/** The monitors' count (Uptime Kuma, through the Argo snapshot): `null` in the overview is off, never read, or older than 10 minutes. */
export const ReadUptime = z
  .object({
    up: z.number().int(),
    down: z.number().int(),
    /** every counted monitor: groups and paused ones are left out, pending and maintenance count here only */
    total: z.number().int(),
    /** the names of the monitors that are down: sorted, at most 10 */
    downNames: z.array(z.string()).max(10),
    /** when the snapshot was read */
    at: iso,
  })
  .meta({ id: 'ReadUptime' })
export type ReadUptime = z.infer<typeof ReadUptime>

export const ReadOverview = z
  .object({
    version: z.literal(READ_API_VERSION),
    now: iso,
    /** when the figures behind asks, health, accounts and queue were read (now: they are read per request) */
    builtAt: iso,
    counts: ReadOverviewCounts,
    asks: z.array(ReadAsk),
    humanQueue: z.array(ReadAsk),
    health: z.array(ReadHealthLine),
    accounts: z.array(ReadAccountQuota),
    uptime: ReadUptime.nullable(),
    /** the open Issues, newest activity first */
    issues: z.array(ReadIssueCard),
    /** `effective` is the whole queue's state; `spawns` stays empty (a lead's start is not a queue row any more); `projects` are the per-project states */
    queue: z.object({
      effective: z.enum(['run', 'drain']),
      spawns: z.array(z.unknown()),
      projects: z.record(z.string(), z.enum(['run', 'drain'])),
    }),
  })
  .meta({ id: 'ReadOverview' })
export type ReadOverview = z.infer<typeof ReadOverview>

export const ReadHealthList = z.object({ health: z.array(ReadHealthLine) }).meta({ id: 'ReadHealthList' })
export type ReadHealthList = z.infer<typeof ReadHealthList>

export const ReadAccountList = z.object({ accounts: z.array(ReadAccountQuota) }).meta({ id: 'ReadAccountList' })
export type ReadAccountList = z.infer<typeof ReadAccountList>

// --- the change stream -------------------------------------------------------------------------------------------------

export const CHANGE_KINDS = [
  'issue',
  'session',
  'decision',
  'artifact',
  'errand',
  'signal',
  'thread',
  'queue',
  'plan',
  'place',
  'agent',
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]

/** What a client of `GET /v1/stream` may ask for, each as `<ask>=1`. */
export const STREAM_ASKS = ['beat', 'at-work', 'now'] as const
export type StreamAsk = (typeof STREAM_ASKS)[number]

/**
 * Which ask a change of each kind needs. A page built before a frame or a kind existed cannot read it and reads everything
 * again, so what is new goes only to a client that asks: the four later kinds came with the beat.
 */
export const KIND_ASKED_BY: Record<ChangeKind, StreamAsk | 'always'> = {
  issue: 'always',
  session: 'always',
  decision: 'always',
  artifact: 'always',
  errand: 'always',
  signal: 'always',
  thread: 'always',
  queue: 'beat',
  plan: 'beat',
  place: 'beat',
  agent: 'beat',
}

/** What `factory land` takes from `read test-failures`: the tests the red CI runs failed on, and on which branches. */
export const ReadCiReds = z
  .object({
    ci: z.object({
      tests: z.array(
        z.object({
          file: z.string(),
          name: z.string(),
          branches: z.number().int(),
          on: z.array(z.string()),
          since: iso,
          greenOnRerun: z.number().int(),
          issue: z.string().nullable(),
        }),
      ),
    }),
  })
  .meta({ id: 'ReadCiReds' })
export type ReadCiReds = z.infer<typeof ReadCiReds>

/** The `data:` of one frame of `GET /v1/stream`: kinds, ids and states, never an Issue's text. */
export const ReadChange = z
  .object({
    /** the cursor that resumes after this change */
    cursor: z.string(),
    kind: z.enum(CHANGE_KINDS),
    issue: z.number().int().nullable(),
    ref: z.string().nullable(),
    subject: z.string().nullable(),
    detail: z.record(z.string(), z.unknown()),
    at: iso,
  })
  .meta({ id: 'ReadChange' })
export type ReadChange = z.infer<typeof ReadChange>

/** The `data:` of a `beat` frame, sent every 5 seconds: how long the oldest change held back has waited, 0 while none. */
export const StreamBeat = z.object({ lagMs: z.number().int().min(0) }).meta({ id: 'StreamBeat' })
export type StreamBeat = z.infer<typeof StreamBeat>

/** The first frame of a stream: the cursor it starts from. */
export const StreamHello = z
  .object({ version: z.literal(READ_API_VERSION), cursor: z.string() })
  .meta({ id: 'StreamHello' })
export type StreamHello = z.infer<typeof StreamHello>
