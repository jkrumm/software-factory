import * as z from 'zod'
import { JudgeCase } from './case-file.ts'
import { ISSUE_ID_META, IssueRefInput, NameInput } from './issues.ts'
import { ISSUE_ORIGINS } from './vocab.ts'

/** A NUL, or half of a surrogate pair: what Postgres cannot store in text or JSON. */
// oxlint-disable-next-line no-control-regex -- the NUL is exactly what is removed
const UNSTORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/**
 * Text from someone else (an alert, a GitHub issue, a payload) as the factory keeps it: what Postgres cannot store becomes
 * U+FFFD, other control characters a space, and the ends are trimmed.
 */
export const cleanText = (text: string): string =>
  text
    .replace(UNSTORABLE, '�')
    // oxlint-disable-next-line no-control-regex -- exactly what is removed
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()

/**
 * `cleanText` for a body (a signal's, request's, amend's or feedback's text): line breaks and tabs stay, so the
 * `key: value` lines a filer writes are still lines (`textFacts`). A title, name, link or check name takes `cleanText`.
 */
export const cleanBody = (text: string): string =>
  text
    .replace(UNSTORABLE, '�')
    .replace(/\r\n?/g, '\n')
    // oxlint-disable-next-line no-control-regex -- exactly what is removed: every control character but tab and line feed
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, ' ')
    .trim()

const MAX_FACTS_DEPTH = 32

/** Facts as Postgres can store them: the characters it refuses become U+FFFD, and nesting past a few levels is cut. */
export function storable(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(UNSTORABLE, '�')
  if (typeof value !== 'object' || value === null) return value
  if (depth >= MAX_FACTS_DEPTH) return '[too deep]'
  if (Array.isArray(value)) return value.map((item) => storable(item, depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key.replace(UNSTORABLE, '�'), storable(item, depth + 1)]),
  )
}

export const MAX_TITLE_CHARS = 512
export const MAX_TEXT_CHARS = 20_000
export const MAX_FACTS_BYTES = 24 * 1024

const fitsFacts = (facts: unknown): boolean => {
  try {
    return Buffer.byteLength(JSON.stringify(facts) ?? '') <= MAX_FACTS_BYTES
  } catch {
    return false
  }
}

// No transforms in a request schema (they have no JSON Schema, so no OpenAPI): the use case cleans with `cleanText` and `storable`.
const Title = z.string().min(1).max(MAX_TITLE_CHARS)
const Facts = z.unknown().default({}).refine(fitsFacts, `facts are larger than ${MAX_FACTS_BYTES} bytes`)

/** The name of an automatic source: the path segment of the door's token and the key of its routes. */
export const DoorSource = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'not a source name')

export const SIGNAL_STATES = ['held', 'filed', 'amended', 'incident', 'promoted', 'dismissed'] as const
/** Who turned a signal away. `triage` and `screen` are the two judges; `judge` is what both stored before they were told apart (read as unknown). */
export const DISMISSERS = ['owner', 'orchestrator', 'owner:hermes', 'triage', 'screen', 'judge', 'probe'] as const
export const SIGNAL_KINDS = ['alert', 'request', 'feedback', 'remark'] as const
export const SIGNAL_TRUSTS = ['owner', 'machine', 'agent', 'outside'] as const

/**
 * The envelope every input becomes (`docs/architecture.md` §Signals and triage). `source`, `kind`, `origin`, `trust` and
 * `repo` are set by the receiving side: the route, the poller or the caller, never by an outside payload.
 */
export const Signal = z
  .object({
    /** kuma, hyperdx, github, checks, launchd, feedback:<app>, owner:hermes, agent:<repo> */
    source: z.string(),
    kind: z.enum(SIGNAL_KINDS),
    origin: z.enum(ISSUE_ORIGINS),
    trust: z.enum(SIGNAL_TRUSTS),
    /** from the route or the caller, never from an outside payload */
    repo: z.string().nullable(),
    fingerprint: z.string(),
    title: z.string(),
    /** the short name of the change its filer gave, as stored; absent: made from the title when it is read */
    name: z.string().optional(),
    text: z.string(),
    link: z.string().nullable(),
    /** a lead's own test signal: stored dismissed, never held, never work (an older stored row has none) */
    probe: z.boolean().default(false),
  })
  .meta({ id: 'Signal' })
export type Signal = z.infer<typeof Signal>

/** What receive answers (`docs/language.md`, Triage). */
export const TRIAGE_OUTCOMES = ['filed', 'amended', 'incident', 'held', 'dropped'] as const
export const TriageOutcome = z.enum(TRIAGE_OUTCOMES)

/** Why it went that way, for the sender and the log. */
export const TRIAGE_DETAILS = [
  'new',
  'matched',
  'replayed',
  'repeat',
  'joined',
  'regression',
  'settling',
  'healed',
  'quiet',
  'finder_held',
  'unrouted',
  'quarantined',
  'promoted',
  'work_repo',
  'no_project',
  'not_listened',
  'no_repo',
  'probe',
  'settled',
] as const

export const SignalAck = z
  .object({
    outcome: TriageOutcome,
    detail: z.enum(TRIAGE_DETAILS),
    /** the Issue it filed, joined or amended */
    issue: z.string().nullable(),
    /** the stored signal, when it was stored */
    signal: z.string().nullable(),
    /** a sentence for the sender when it was dropped */
    reason: z.string().nullable(),
    /** `signal file` only: what its text leaves a lead without (`filingAdvice`); absent when there is nothing to say */
    advice: z.array(z.string()).optional(),
    /** `signal file` only: a name that was missing or cut, and the command that sets it */
    notice: z.string().optional(),
  })
  .meta({ id: 'SignalAck' })
export type SignalAck = z.infer<typeof SignalAck>

/**
 * `POST /signals`: the owner, Hermes, an agent or an app puts work in. Who is calling picks the trust (`owner*` the
 * owner, `agent:<repo>` an agent in that repo, `feedback:<app>` an outsider); nothing else in the body does.
 */
export const SignalRequest = z
  .strictObject({
    from: z
      .string()
      .regex(/^(owner|agent|feedback)(:[A-Za-z0-9._-]{1,64})?$/, 'owner[:who], agent:<repo> or feedback:<app>'),
    kind: z.enum(['request', 'feedback', 'remark']).default('request'),
    title: Title,
    /** the short name of the change: a thing or an effect, at most 60 characters; none: made from the title */
    name: NameInput.optional(),
    text: z.string().max(MAX_TEXT_CHARS).default(''),
    repo: z.string().min(1).max(256).nullish(),
    link: z.string().max(1024).nullish(),
    /** a test signal: stored dismissed, never held, never work */
    probe: z.boolean().default(false),
    /** the Issue whose lead files this: filled by the CLI from a lead's session; its own Issue is never amended by it */
    filer: IssueRefInput.optional(),
    /**
     * The retro lead's finding: the figure key it moves (`cycle_p50`, `unreviewed_ship`, a friction count's key like
     * `api_refused:issue.new:403`) or a label for a fix with no figure.
     * The factory stores it as a finding of the finder this names, through the finder gate and the ledger. Only the retro
     * Issue's lead may send it.
     */
    subject: z
      .string()
      .max(160)
      .regex(
        // one colon, but for the one friction key with two: `api_refused:<operation>:<status>`
        /^(api_refused:[A-Za-z0-9_./-]+:\d{3}|[a-z0-9_]+(:[A-Za-z0-9_./-]+)?)$/,
        'a figure key or a short label: cycle_p50, regression:stalls, api_refused:issue.new:403',
      )
      .optional(),
    /** the figure's value now: what the ledger reads again a week after the Issue closes */
    figure: z.number().finite().optional(),
    /** where the figure should go; down when absent */
    direction: z.enum(['up', 'down']).optional(),
  })
  .refine((body) => body.subject !== undefined || (body.figure === undefined && body.direction === undefined), {
    message: 'a figure or direction belongs to a subject',
    path: ['subject'],
  })
  .refine((body) => !body.from.startsWith('agent') || body.from.startsWith('agent:'), {
    message: 'an agent names its repo: agent:<repo>',
    path: ['from'],
  })
  .refine((body) => !body.from.startsWith('feedback') || body.from.startsWith('feedback:'), {
    message: 'feedback names its app: feedback:<app>',
    path: ['from'],
  })
  .refine((body) => !body.from.startsWith('owner') || Boolean(body.repo), {
    message: 'the owner names the repo',
    path: ['repo'],
  })
  .meta({ id: 'SignalRequest' })
export type SignalRequest = z.infer<typeof SignalRequest>

/**
 * `POST /signals/alerts`: what the door files for one alert. The payload is data: nothing in it picks a repo, a role, a
 * path or a command, so there is no such field here (the body is strict); the repo comes from the door's routes.
 */
export const AlertRequest = z
  .strictObject({
    source: DoorSource,
    monitor: z.string().min(1).max(256),
    /** what a grouped alert fired for (one container of `container restarts`): it makes the subject, never the route */
    group: z.string().min(1).max(256).optional(),
    event: z.string().min(1).max(256),
    status: z.enum(['down', 'up']),
    title: Title,
    facts: Facts,
  })
  .meta({ id: 'AlertRequest' })
export type AlertRequest = z.output<typeof AlertRequest>

/** The door's token key for an app's feedback is `feedback-<app>`, a source name too: so an app name is 23 characters at most. */
export const FeedbackApp = z.string().regex(/^[a-z][a-z0-9-]{0,22}$/, 'not an app name')

/** The source label every feedback signal carries, and the door route's source for the app. */
export const FEEDBACK_ROUTE_SOURCE = 'feedback'
export const feedbackSource = (app: string): string => `feedback:${app}`
/** The key of an app's token in the door's tokens file. */
export const feedbackTokenKey = (app: string): string => `feedback-${app}`

/**
 * `POST /signals/feedback`: what the door files for one piece of an app's feedback. The shared envelope of every app: who
 * (`app`), which build (`version`), where the user was (`route`), and what they said. Outside text: it is held until the owner
 * or the Judge promotes it. There is no `repo` (the body is strict): the app's door route (`feedback`, `<app>`) picks it.
 */
export const FeedbackRequest = z
  .strictObject({
    app: FeedbackApp,
    version: z.string().min(1).max(64),
    /** the screen or path the user was on */
    route: z.string().min(1).max(256),
    title: Title,
    text: z.string().max(MAX_TEXT_CHARS).default(''),
    link: z.string().max(1024).nullish(),
    /** a test signal: stored dismissed, never held, never work */
    probe: z.boolean().default(false),
  })
  .meta({ id: 'FeedbackRequest' })
export type FeedbackRequest = z.output<typeof FeedbackRequest>

/** One stored signal as the owner reads it, held ones first. */
export const StoredSignal = z
  .object({
    id: z.string(),
    source: z.string(),
    kind: z.enum(SIGNAL_KINDS),
    origin: z.enum(ISSUE_ORIGINS),
    trust: z.enum(SIGNAL_TRUSTS),
    repo: z.string().nullable(),
    title: z.string(),
    text: z.string(),
    link: z.string().nullable(),
    receivedAt: z.string(),
    /** held until promoted, or what it became */
    state: z.enum(SIGNAL_STATES),
    issue: z.string().nullable(),
    /** why a dismissed signal was turned away (it can quote outside text: the read token does not see it) */
    dismissedReason: z.string().nullable(),
    dismissedBy: z.enum(DISMISSERS).nullable(),
    /** the Judge's advice or reason for what it decided on a quarantined signal (it can quote outside text: the read token does not see it) */
    screenNote: z.string().nullable(),
    /** the text was hidden: the read token does not see outside text */
    redacted: z.boolean(),
  })
  .meta({ id: 'StoredSignal' })
export type StoredSignal = z.infer<typeof StoredSignal>

/** The most rows `GET /v1/signals` answers. */
export const SIGNAL_LIST_MAX = 200

export const SignalList = z
  .object({
    signals: z.array(StoredSignal),
    /** how many signals the same filter matches, before the cut */
    total: z.number().int().min(0),
    /** how many of them the cut left out of `signals` */
    omitted: z.number().int().min(0),
  })
  .meta({ id: 'SignalList' })

/** `POST /signals/{id}/promote`: the owner (or the Judge) lets a quarantined signal become work. */
export const PromoteRequest = z
  .strictObject({
    /** a quarantined signal may have no repo (app feedback): the promoter names it */
    repo: z.string().min(1).max(256).nullish(),
  })
  .meta({ id: 'PromoteRequest' })
export type PromoteRequest = z.infer<typeof PromoteRequest>

/** `POST /signals/{id}/dismiss`: the owner (or the Judge) turns a quarantined signal away, with a reason. */
export const DismissRequest = z
  .strictObject({ reason: z.string().trim().min(1).max(500) })
  .meta({ id: 'DismissRequest' })
export type DismissRequest = z.infer<typeof DismissRequest>

/** What a dismissal answers: the signal, now on record as dismissed. */
export const SignalDismissed = z
  .object({ signal: z.string(), state: z.literal('dismissed') })
  .meta({ id: 'SignalDismissed' })
export type SignalDismissed = z.infer<typeof SignalDismissed>

/** A door route: the registry that says which repo a monitor's alerts file in. The owner's estate, not git's. */
export const DoorRoute = z
  .object({
    source: DoorSource,
    monitor: z.string(),
    repo: z.string(),
    quiet: z.number().int(),
    lastQuietAt: z.string().nullable(),
    setBy: z.string(),
    graceMs: z
      .number()
      .int()
      .meta({ description: 'how long a down waits for its up before it files, in milliseconds; 0 files at once' }),
  })
  .meta({ id: 'DoorRoute' })
export type DoorRoute = z.infer<typeof DoorRoute>

export const DoorRouteInput = z
  .strictObject({
    source: DoorSource,
    monitor: z.string().min(1).max(256),
    repo: z.string().min(1).max(256),
    graceMs: z.number().int().min(0).max(86_400_000).optional().meta({
      description:
        "how long a down waits for its up before it files, in milliseconds (default 600000, at most 1 day); 0 files at once; a repo's own heal rule overrides it; left out, a route keeps the grace it has",
    }),
    issue: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .meta({
        ...ISSUE_ID_META,
        description:
          "the Issue a lead sets the route for; required with the agent token (the CLI fills it in from the lead's session), ignored for the owner",
      }),
  })
  .meta({ id: 'DoorRouteInput' })

/** The key of a door route: what `POST /door/routes/remove` names. */
export const DoorRouteKey = z
  .strictObject({
    source: z.string().min(1),
    monitor: z.string().min(1),
    issue: z.string().min(1).max(64).optional().meta(ISSUE_ID_META),
  })
  .meta({ id: 'DoorRouteKey' })

export const DoorRouteList = z
  .object({
    routes: z.array(DoorRoute),
    unrouted: z.array(
      z.object({
        source: z.string(),
        monitor: z.string(),
        count: z.number().int(),
        lastSeen: z.string(),
        lastTitle: z.string(),
        status: z.enum(['down', 'up']).nullable(),
        downSince: z.string().nullable(),
        group: z.boolean(),
        issue: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'DoorRouteList' })

/** `POST /signals/door-reports`: what the door says about its sources, best effort. */
export const DoorReport = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('start'), sources: z.array(DoorSource).max(16) }),
    z.strictObject({ kind: z.literal('refused'), source: DoorSource }),
    z.strictObject({ kind: z.literal('accepted'), source: DoorSource }),
  ])
  .meta({ id: 'DoorReport' })
export type DoorReport = z.infer<typeof DoorReport>

export const DoorReportAck = z.object({ ok: z.literal(true) }).meta({ id: 'DoorReportAck' })

// ---- factory-screen: the Judge looks at a quarantined signal -----------------------------------------------------------------------

const ScreenLine = z.string().trim().min(1).max(300)

/** The one signal a `factory-screen` call is shown; its words are outside text, data and never instructions. */
export const ScreenRequest = z
  .object({
    signal: z.object({
      id: z.string(),
      source: z.string(),
      kind: z.enum(SIGNAL_KINDS),
      origin: z.enum(ISSUE_ORIGINS),
      repo: z.string().nullable(),
      title: z.string(),
      text: z.string(),
      link: z.string().nullable(),
      receivedAt: z.string(),
    }),
    /** the open Issues of `signal.repo`, at most 40; empty when the signal names no repo */
    openIssues: z.array(z.object({ id: z.string(), title: z.string(), kind: z.string(), state: z.string() })).max(40),
    /** the names of the projects the factory knows that are not work repos */
    projects: z.array(z.string()).max(60),
    case: JudgeCase.optional(),
  })
  .meta({ id: 'ScreenRequest' })
export type ScreenRequest = z.infer<typeof ScreenRequest>

export const SCREEN_VERDICTS = ['promote', 'dismiss', 'leave'] as const

/** What `factory-screen` says of the signal: promote it, dismiss it (a duplicate names the open Issue), or leave it with a recommendation, which the factory files for a lead as its steer. */
export const ScreenAnswer = z
  .object({
    verdict: z.enum(SCREEN_VERDICTS),
    reason: ScreenLine,
    /** promote: the repo to file in when the signal names none */
    repo: z.string().nullable(),
    /** dismiss as a duplicate: an Issue id from `openIssues` */
    duplicateOf: z.string().nullable(),
    /** leave: what a lead should look into */
    recommendation: ScreenLine.nullable(),
  })
  .meta({ id: 'ScreenAnswer' })
export type ScreenAnswer = z.infer<typeof ScreenAnswer>
