import * as z from 'zod'
import { SHELVED_HISTORY_KIND, type StoredQueueKind } from './capacity.ts'
import { isQueueKind } from './reasons.ts'
import { IssueRef } from './planning.ts'
import { WaitCount } from './wait-cause.ts'

/**
 * The factory now (`GET /v1/now`, `factory read now`): the one read of the rail's state, the Overview and its rooms. Every
 * word has its one definition here, with the sentence a screen shows; no screen counts for itself. The products and
 * `other` add up to the headline in every count and every bucket (`lasts` is a time and has no sum).
 */
export const NOW_WORDS = {
  atWork: { word: 'at work', sentence: 'Agents that build, check, review or land right now.' },
  proving: { word: 'proving', sentence: 'Shipped, and watched until the change has proved itself.' },
  queued: { word: 'queued', sentence: 'Changes no agent has yet.' },
  canStart: {
    word: 'can start',
    sentence: 'Only the machine, an account or the pace of starts keeps it from an agent.',
  },
  cannotYet: {
    word: 'cannot yet',
    sentence: 'Something else comes first: a place, another change, a date, a gate, a later plan or a pause.',
  },
  shipped: { word: 'shipped', sentence: 'Changes that closed as done or healed in this window.' },
  lasts: { word: 'lasts', sentence: 'How long the filed work keeps the agents busy at the recent pace.' },
  building: { word: 'building', sentence: 'The agent writes the change.' },
  checking: { word: 'checking', sentence: 'Its tests run, or wait for a slot.' },
  reviewing: { word: 'reviewing', sentence: 'A second agent reads the change.' },
  landing: { word: 'landing', sentence: 'It is being merged.' },
  goingLive: { word: 'going live', sentence: 'It is being deployed.' },
  setAside: { word: 'set aside', sentence: 'Started, then it waits for something that is not him.' },
  pausedByYou: { word: 'paused by you', sentence: 'He paused it or put it off: it never counts as waiting for him.' },
  stuck: {
    word: 'stuck',
    sentence:
      'Nothing has moved: no command runs and its agent wrote nothing for longer than nine in ten changes stay at its station, and over ten minutes.',
  },
  asksYou: { word: 'asks you', sentence: 'It waits for his answer or his hands.' },
} as const satisfies Record<string, { word: string; sentence: string }>

const label = <W extends string>(word: W) => `${word.charAt(0).toUpperCase()}${word.slice(1)}` as Capitalize<W>

/** The counts' words as a label starts them; a screen never writes one itself (`scripts/vocabulary.ts`). */
export const STATE_LABELS = {
  atWork: label(NOW_WORDS.atWork.word),
  proving: label(NOW_WORDS.proving.word),
  queued: label(NOW_WORDS.queued.word),
  canStart: label(NOW_WORDS.canStart.word),
  cannotYet: label(NOW_WORDS.cannotYet.word),
} as const

/** The queue reasons of a product with no free agent: its own places or its lane are all taken. */
export const PLACE_QUEUE_KINDS: ReadonlySet<string> = new Set<StoredQueueKind>(['claim', 'lane'])

/** Whether a queue reason leaves an Issue in `canStart`: only the host, an account or the pace of starts keeps it. A new kind fails `tsc` until it has its line. */
export const NOW_CAN_START: Record<StoredQueueKind, boolean> = {
  boot: true,
  load: true,
  memory: true,
  disk: true,
  tests: true,
  window: true,
  cap: true,
  aim: true,
  chain: false,
  line: false,
  finalizing: false,
  spec: false,
  date: false,
  gate: false,
  plan_paused: false,
  [SHELVED_HISTORY_KIND]: false,
  plan_later: false,
  unknown_project: false,
  drain: false,
  doctor: false,
  lane: false,
  claim: false,
}

/**
 * The queue reasons that hold a queued Issue (not the host, an account or the pace of starts), the first first. The first is
 * what every count of waiting Issues names it by.
 */
export const queueHoldsOf = (kinds: readonly string[]): string[] =>
  kinds.filter((kind) => !(isQueueKind(kind) && NOW_CAN_START[kind]))

/**
 * The one kind a queued Issue is named and counted by: its primary hold, else its first queue reason; null with no
 * reading. Every read that names a waiting Issue reads it here.
 */
export const holdKindOf = (reason: { kind: string; kinds?: readonly string[] } | null | undefined): string | null =>
  reason ? (queueHoldsOf(reason.kinds ?? [reason.kind])[0] ?? reason.kind) : null

export const NOW_WINDOWS = ['24h', '7d', '14d', '30d'] as const
export type NowWindow = (typeof NOW_WINDOWS)[number]
/** the bucket of each window; the buckets lie on UTC multiples of it */
export const NOW_BUCKETS = { '24h': 'hour', '7d': '3h', '14d': '3h', '30d': 'day' } as const satisfies Record<
  NowWindow,
  string
>

export const NowQuery = z.object({
  window: z.enum(NOW_WINDOWS).optional(),
  /** where the absence a visit mark just ended began (`awayFrom`): the head says what happened since */
  since: z.iso.datetime().optional(),
  /** a stretch of hours, both or neither: the head, the counts and the product rows then speak of it (`NowModel.stretch`) */
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
})
/** How far back a stretch may begin, in days. */
export const NOW_STRETCH_MAX_DAYS = 31
export type NowQuery = z.infer<typeof NowQuery>

const at = z.iso.datetime()
const count = z.number().int().min(0)

/** The readings the answer is made of; each fails alone. */
export const NOW_PARTS = ['work', 'queue', 'clock', 'lasts'] as const
export type NowPartName = (typeof NOW_PARTS)[number]

export const NowPart = z.strictObject({
  /** `old`: the newest try failed and these are the figures of the last one that worked; `failed`: there is none, its figures are null */
  state: z.enum(['ok', 'old', 'failed']),
  /** when the figures were read; null: never */
  readAt: at.nullable(),
})
export type NowPart = z.infer<typeof NowPart>

/** What holds the factory back this minute. A limit names no work repo: `project` is null and `words` say none. */
export const NowLimit = z.strictObject({
  kind: z.string().min(1),
  /** the kind in words short enough for a headline */
  words: z.string().min(1),
  project: z.string().nullable(),
  since: at,
  proof: z.array(z.strictObject({ words: z.string(), value: z.number(), unit: z.string().nullable() })),
  /** what would hold it back next */
  second: z.strictObject({ kind: z.string().min(1), words: z.string().min(1) }).nullable(),
  readAt: at,
})
export type NowLimit = z.infer<typeof NowLimit>

/** How many further open Issues `GET /v1/limit` names. */
export const CURE_OTHERS = 10

export const LimitCureState = z.enum(['next', 'building', 'live', 'waiting'])
export type LimitCureState = z.infer<typeof LimitCureState>

/** A further repair of the same limit: only a waiting one can still be put next. */
export const LimitOtherCure = z.object({ issue: IssueRef, title: z.string(), short: z.string(), state: LimitCureState })

export const LimitCure = z.object({
  issue: IssueRef,
  title: z.string(),
  short: z.string(),
  /** `next`: it has a place before every plan rank; `building`: a lead has it; `live`: shipped; `waiting`: queued on its own rank */
  state: LimitCureState,
  /** since when it has been next or live; null for the other states */
  since: z.string().nullable(),
  /** true when the factory put it first itself */
  auto: z.boolean(),
  /** its automatic place was taken back: the rule does not choose it again */
  undone: z.boolean(),
})
export type LimitCure = z.infer<typeof LimitCure>

/** `GET /v1/limit`; a null `limit`: no look was ever stored. */
export const LimitNowReply = z
  .object({
    /** when it was read */
    at,
    limit: NowLimit.nullable(),
    /** `none`: no repair is written for this limit; null: no limit, or one nothing can repair */
    cure: z.union([z.literal('none'), LimitCure]).nullable(),
    /** further open Issues that cure it, the oldest first */
    others: z.array(LimitOtherCure).max(CURE_OTHERS),
  })
  .meta({ id: 'LimitNowReply' })
export type LimitNowReply = z.infer<typeof LimitNowReply>

/** An absence this long is a return: the head says what came out while he was away. */
export const NOW_AWAY_MS = 2 * 3_600_000

/** An absence this long is told by undertaking: the head names the plans done and "The week" stands above the clock. */
export const NOW_WEEK_AWAY_MS = 3 * 86_400_000
/** The undertakings "The week" names; the rest is one row. */
export const NOW_WEEK_ROWS = 12

/** One undertaking of a stretch: a group of plans (an initiative), else a plan. */
export const NowUndertaking = z.strictObject({
  /** `<project>/<plan>`, or an initiative's `<project>/<slug>` */
  id: z.string(),
  group: z.boolean(),
  name: z.string(),
  /** build rows done, of `total`, however long ago they were done */
  built: count,
  total: count,
  /** its Issues that shipped in the stretch */
  shipped: count,
  /** when its bar begins: its first Issue filed, else the stretch's start */
  from: at,
  /** once over, its last close; null while it runs */
  overAt: at.nullable(),
  /** once over, the first line of its closing card: what he has now; else null */
  closing: z.string().nullable(),
})
export type NowUndertaking = z.infer<typeof NowUndertaking>

/** What shipped in a stretch, by undertaking; `shipped` is the rows' sum with `more`, `upkeep` and `work`. */
export const NowWeek = z.strictObject({
  /** the absence's start when he was away for `NOW_WEEK_AWAY_MS`, else seven days before `to` */
  from: at,
  to: at,
  shipped: count,
  /** the plans with a ship in the stretch that are over */
  plansDone: count,
  /** at most `NOW_WEEK_ROWS`, by steps built */
  undertakings: z.array(NowUndertaking).max(NOW_WEEK_ROWS),
  /** the undertakings past the rows; null with none */
  more: z.strictObject({ count, shipped: count }).nullable(),
  /** shipped Issues of no plan */
  upkeep: count,
  /** shipped Issues of work repos, unnamed */
  work: count,
})
export type NowWeek = z.infer<typeof NowWeek>

/**
 * The one verdict, built in code (`read/now-head.ts`): `stretch` when one is asked, else the first that fits: `broken`,
 * `away` after an absence of two hours or more, the limit of the minute, `idle` with nothing to do, `unknown`
 * without a reading.
 */
export const NowHead = z.strictObject({
  kind: z.enum(['broken', 'away', 'limit', 'idle', 'unknown', 'stretch']),
  title: z.string(),
  /** one plain sentence under it; null: the title says it all */
  line: z.string().nullable(),
  /** under an away head: the clock that runs out today and needs him (`needsHim`), else the limit in small */
  under: z
    .strictObject({
      words: z.string(),
      needsHim: z.boolean(),
      action: z.strictObject({ words: z.string(), target: z.string() }).nullable(),
    })
    .nullable(),
})
export type NowHead = z.infer<typeof NowHead>

export const NOW_DATE_KINDS = [
  'reset_offer',
  'account_reset',
  'offer_end',
  'github',
  'gate',
  'dated',
  'plan_start',
  'measurement_end',
  'drain_end',
] as const
export const NOW_DATES = 8

/** A stored date ahead. `target`: a path of the Console or an address outside it. */
export const NowDate = z.strictObject({
  at,
  kind: z.enum(NOW_DATE_KINDS),
  words: z.string(),
  needsHim: z.boolean(),
  target: z.string(),
})
export type NowDate = z.infer<typeof NowDate>

/** A queue reason with its name (`limitName`) and the Issues it holds. */
export const NowReason = z.strictObject({ kind: z.string(), words: z.string(), count })
export type NowReason = z.infer<typeof NowReason>

/** The windows with a series: a point every `stepMinutes`, at the middle of its step, each over the `hours` around it. */
export const NOW_SERIES = {
  '24h': { stepMinutes: 20, hours: 1 },
  '7d': { stepMinutes: 180, hours: 3 },
  '14d': { stepMinutes: 180, hours: 3 },
} as const satisfies Partial<Record<NowWindow, { stepMinutes: number; hours: number }>>

const means = z.array(z.number().min(0).nullable())

/** A machine's figures per point, in the order of `points`; null: the factory has no reading of it in that stretch. */
export const NowSeriesMachine = z.strictObject({
  key: z.string(),
  name: z.string(),
  /** the mean and the highest of the minute loads, as a share of the machine's limit (1: at it) */
  load: means,
  loadMost: means,
  /** the checks running on it: their mean number, and the most at once */
  checks: means,
  checksMost: means,
})
export type NowSeriesMachine = z.infer<typeof NowSeriesMachine>

/**
 * The window in finer steps than its buckets. A point's figures are of the `hours` around `at`, cut at the reading: on the
 * day the point at :30 equals that hour's bucket.
 */
export const NowSeries = z.strictObject({
  hours: z.number().positive(),
  points: z.array(
    z.strictObject({
      at,
      atWork: z.number().min(0),
      atWorkMost: count,
      queued: z.number().min(0),
      queuedMost: count,
    }),
  ),
  /** the mini first */
  machines: z.array(NowSeriesMachine),
})
export type NowSeries = z.infer<typeof NowSeries>

/** Parts: `work` for atWork, proving and queued; `queue` for the split; `clock` for shipped. */
const figures = {
  atWork: count.nullable(),
  proving: count.nullable(),
  queued: count.nullable(),
  canStart: count.nullable(),
  cannotYet: count.nullable(),
  /** closed done or healed in the window */
  shipped: count.nullable(),
  shipped24h: count.nullable(),
}

const row = {
  ...figures,
  /** shipped per bucket, in the order of `buckets` */
  shippedPerBucket: z.array(count),
  /** the means over each bucket, as the headline's `atWork` and `queued` are; absent from an older server */
  atWorkPerBucket: z.array(z.number().min(0)).optional(),
  queuedPerBucket: z.array(z.number().min(0)).optional(),
}

export const NowModel = z
  .strictObject({
    at,
    window: z.enum(NOW_WINDOWS),
    /**
     * The stretch asked for, `to` no later than the reading; absent: none. With it `counts`, `products` and `other` are of
     * the stretch: `shipped` and `shipped24h` what closed in it, `atWork`, `proving` and `queued` their means over it,
     * and what only the present knows (the split, its reasons, how long the work lasts) is null. `buckets` stay the window's.
     */
    stretch: z
      .strictObject({
        from: at,
        to: at,
        /** the outages that began in it, and those still open from before; null: not read. A work repo's is not named */
        broke: z.array(z.strictObject({ at, words: z.string(), issue: z.number().int().nullable() })).nullable(),
      })
      .optional(),
    bucket: z.enum(['hour', '3h', 'day']),
    parts: z.strictObject({ work: NowPart, queue: NowPart, clock: NowPart, lasts: NowPart }),
    /** null: not named */
    limit: NowLimit.nullable(),
    head: NowHead,
    /** the next stored dates, soonest first, none past; at most `NOW_DATES`, within one window ahead */
    dates: z.array(NowDate).max(NOW_DATES),
    /** what is broken now (`read faults`): how many, and the short names of those with one in its order (a work repo's is counted and never named, so there may be fewer); null: not read */
    faults: z.strictObject({ count: z.number().int().min(0), names: z.array(z.string()) }).nullable(),
    counts: z.strictObject({
      ...figures,
      /** the runway's whole hours, work repos left out; null: not read, or no pace to say it by */
      lastsHours: count.nullable(),
    }),
    /** the one line of why so little runs, with its counts; null: not read, or a stretch is asked; absent from an older server */
    why: z.string().nullable().optional(),
    /** the mean of the agents at work over seven days, the one "usually" of every screen; null: not read; absent from an older server */
    usualAtWork: count.nullable().optional(),
    /** `cannotYet` by its first reason, the largest first: they add up to it */
    cannotYetReasons: z.array(NowReason),
    /** the whole queue's causes by kind and by who ends them, counted as `read queue` counts them; empty: unread */
    waits: z.array(WaitCount),
    /** the window to the time the clock was read, oldest first; empty: never read */
    buckets: z.array(
      z.strictObject({
        from: at,
        to: at,
        /** its hours are not over: it ends at the reading and will grow */
        running: z.boolean(),
        shipped: count,
        /** the means over `from` to `to` */
        atWork: z.number().min(0),
        queued: z.number().min(0),
        /**
         * The usual day: the median of the same hour over the seven days before, of ships and of the agents at work. Only
         * the hourly window has it; absent from an older server.
         */
        usual: z.strictObject({ shipped: z.number().min(0), atWork: z.number().min(0) }).optional(),
      }),
    ),
    /** the window in steps (`NOW_SERIES`); absent: none for this window, or an older server; null: not read */
    series: NowSeries.nullable().optional(),
    /** "The week": given for `window=7d` and after an absence of `NOW_WEEK_AWAY_MS`; null: not read */
    undertakings: NowWeek.nullable().optional(),
    /** by name; every product with a project that is no work repo */
    products: z.array(
      z.strictObject({
        product: z.string(),
        /** the product's one id (`config/products.json`); `product` is its name; absent from an older server */
        key: z.string().optional(),
        /** the first of its repos, as a project name: what `/projects/<name>` opens */
        project: z.string(),
        ...row,
        lastsHours: count.nullable(),
        /** the reason more than half of its queued Issues share, where it is not the host, an account or the pace */
        own: NowReason.nullable(),
      }),
    ),
    /** the work repos in one sum, and the open Issues of no known project; null with none */
    other: z.strictObject(row).nullable(),
  })
  .meta({ id: 'NowModel' })
export type NowModel = z.infer<typeof NowModel>

/**
 * The `data:` of a `now` frame of the change stream (`?now=1`), the counts of the last day: the whole answer in the first
 * frame of a connection, then `at` and the parts that moved. `failed`: the server could not read it, so the page asks by itself.
 */
export const NowPush = z.union([
  z.object({ now: NowModel }),
  z.object({ changed: NowModel.partial().required({ at: true }) }),
  z.object({ failed: z.literal(true) }),
])
export type NowPush = z.infer<typeof NowPush>

/** The window of the counts the stream carries: what the server pushes and what the page writes them over. */
export const PUSHED_NOW_WINDOW = '24h' satisfies NowWindow

/** The most reads of one `GET /v1/batch`. */
export const BATCH_MAX = 32

/** `GET /v1/batch`: each read's status and body, in the order asked. */
export const BatchReply = z.object({ answers: z.array(z.object({ status: z.number().int(), body: z.unknown() })) })
export type BatchReply = z.infer<typeof BatchReply>
