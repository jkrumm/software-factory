import * as z from 'zod'
import { CheckoutPath, JudgeCase } from './case-file.ts'
import { ISSUE_KINDS, ISSUE_SIZES } from './vocab.ts'

/**
 * The shapes the factory sends the agw workflows and parses back, and the routes that show the loops. The workflow
 * side (`agent-workflows`, `packages/capabilities`) holds its own schemas of the same shapes; `fixtures/loops.json` holds one
 * example request and answer per entry of the factory's `WORKFLOWS` table (`apps/server/test/loops/wire.test.ts` parses them
 * and the copy in agent-workflows, `packages/host/test/fixtures/software-factory-loops.json`, when it is checked out).
 */

const IssueId = z.string().regex(/^issue_[1-9][0-9]*$/, 'an Issue id is issue_<n>')
const Line = z.string().regex(/^[^\r\n\u2028\u2029]{1,240}$/, 'one line, at most 240 characters')
const Text = z.string().trim().min(1).max(4_000)

// ---- factory-steward -----------------------------------------------------------------------------------------------------

export const STALL_CAUSES = ['wall', 'unreported', 'blocked', 'lead_gone', 'regressed'] as const

/** What the steward may do about a stall. None of them asks the owner a question. */
export const STEWARD_ACTIONS = ['wake', 'requeue', 'backoff', 'drop', 'errand', 'none'] as const

export const StewardStall = z.object({
  issue: IssueId,
  repo: z.string().min(1),
  title: z.string().min(1).max(500),
  kind: z.enum(ISSUE_KINDS),
  cause: z.enum(STALL_CAUSES),
  detail: z.string().max(4_000),
  stalledMinutes: z.number().int().min(0),
  attempt: z.number().int().min(0),
  restarts: z.number().int().min(0),
  regressions: z.number().int().min(0),
  stewardWakes: z.number().int().min(0),
  notes: z.array(z.string().max(500)).max(20),
  history: z.array(z.string().max(500)).max(40),
  /** the repo's main checkout and the stalled attempt's worktree, when each is there to look in */
  checkout: CheckoutPath.optional(),
  worktree: CheckoutPath.optional(),
  case: JudgeCase.optional(),
})
export type StewardStall = z.infer<typeof StewardStall>

/**
 * What only a person's hands can end, as the steward writes it: an Errand with the command he runs and a check. The factory
 * runs neither: both are stored as words in the Errand's detail.
 */
export const StewardErrand = z.object({
  summary: z.string().trim().min(1).max(200),
  detail: z.string().max(4_000).nullable().optional(),
  need: z.enum(['secret', 'hands', 'place']),
  command: z.string().trim().min(1).max(2_000),
  /** a shell command that exits 0 while the Errand is still needed */
  check: z.string().trim().min(1).max(2_000),
})
export type StewardErrand = z.infer<typeof StewardErrand>

export const StewardAnswer = z.object({
  /** `raise_decision` is an older workflow's word, read as `backoff`; its form is dropped unread */
  action: z.enum([...STEWARD_ACTIONS, 'raise_decision']),
  note: z.string().max(4_000),
  reason: Line,
  /** with `errand` only */
  errand: StewardErrand.nullable().optional(),
  /** what the steward looked at for this answer, a line each */
  checked: z.string().max(4_000).optional(),
})
export type StewardAnswer = z.infer<typeof StewardAnswer>

// ---- factory-triage ------------------------------------------------------------------------------------------------------

const Candidate = z.object({
  id: IssueId,
  title: z.string().min(1).max(500),
  kind: z.string().min(1).max(40),
  state: z.string().min(1).max(40),
})
export type TriageCandidate = z.infer<typeof Candidate>

/** An Issue of the repo closed in the last day, shown so a restated ask can be answered "already settled". */
const SettledCandidate = z.object({
  id: IssueId,
  title: z.string().min(1).max(500),
  outcome: z.string().min(1).max(40),
  reason: z.string().max(300).nullable(),
})
export type TriageSettled = z.infer<typeof SettledCandidate>

export const TriageAmendRequest = z.object({
  mode: z.literal('amend'),
  repo: z.string().min(1),
  candidates: z.array(Candidate).max(40),
  settled: z.array(SettledCandidate).max(20).default([]),
  signal: z.object({
    title: z.string().min(1).max(500),
    text: z.string().max(8_000),
    source: z.string().min(1).max(100),
    kind: z.enum(['alert', 'request', 'feedback', 'remark']),
    origin: z.string().min(1).max(40),
  }),
  case: JudgeCase.optional(),
})

export const TriageSettleRequest = z.object({
  mode: z.literal('settle'),
  repo: z.string().min(1),
  candidates: z.array(Candidate).max(40),
  issue: z.object({
    id: IssueId,
    title: z.string().min(1).max(500),
    text: z.string().max(8_000),
    kind: z.enum(ISSUE_KINDS),
    origin: z.string().min(1).max(40),
  }),
  case: JudgeCase.optional(),
})

export const TriageRequest = z.discriminatedUnion('mode', [TriageAmendRequest, TriageSettleRequest])
export type TriageRequest = z.infer<typeof TriageRequest>

export const TriageAnswer = z.object({
  amend: IssueId.nullable(),
  settled: IssueId.nullable().optional(),
  /** read by no one: triage adds no edge (settle.ts); a stored or agw answer may still carry it, whatever its value */
  after: z.unknown().optional(),
  kind: z.enum(ISSUE_KINDS).nullable(),
  size: z.enum(ISSUE_SIZES).nullable(),
  /** settle mode: parsed and not applied (NL64: `gate` is the one checkpoint, and only a filer sets it) */
  checkpoint: z.literal('spec').nullable().optional(),
  reason: Line,
})
export type TriageAnswer = z.infer<typeof TriageAnswer>

// ---- factory-hygiene -----------------------------------------------------------------------------------------------------

export const HYGIENE_KINDS = ['stale', 'slop'] as const

/** A tracked file the factory's own scan picked for a read, with the reason it was picked. */
export const HygieneCandidate = z.object({
  /** relative to the checkout root */
  path: z.string().min(1).max(300),
  why: Line,
})
export type HygieneCandidate = z.infer<typeof HygieneCandidate>

/**
 * `cwd` is a read-only checkout of `ref`; the workflow reads the candidates and the code they describe there. `stale` are
 * documents whose code moved on since they were last edited, `slop` are documents edited lately, read for filler.
 */
export const HygieneRequest = z.object({
  repo: z
    .string()
    .regex(/^[A-Za-z0-9._/-]+$/)
    .min(1)
    .max(200),
  cwd: z.string().min(1).max(1_000),
  ref: z.string().min(7).max(64),
  stale: z.array(HygieneCandidate).max(20),
  slop: z.array(HygieneCandidate).max(20),
  /** the most findings the factory will file; the workflow returns its best, no more */
  max: z.number().int().min(1).max(10),
})
export type HygieneRequest = z.infer<typeof HygieneRequest>

export const HygieneFinding = z.object({
  kind: z.enum(HYGIENE_KINDS),
  /** one of the candidates' paths; the factory drops a finding about any other file */
  path: z.string().min(1).max(300),
  title: Line,
  /** what was read: the quoted line or claim, and the code that contradicts it, with line numbers */
  evidence: Text,
  /** what to change */
  fix: Text,
})
export type HygieneFinding = z.infer<typeof HygieneFinding>

export const HygieneAnswer = z.object({
  findings: z.array(HygieneFinding).max(10),
  /** how many candidates were read */
  read: z.number().int().min(0).max(40),
  reason: Line,
})
export type HygieneAnswer = z.infer<typeof HygieneAnswer>

// ---- telemetry-review ----------------------------------------------------------------------------------------------------

export const TELEMETRY_TRIGGERS = ['weekly', 'probe'] as const
export const TELEMETRY_FINDING_TYPES = ['capture', 'alert', 'kpi', 'query', 'fix'] as const
export const TELEMETRY_SEVERITIES = ['info', 'warn', 'error'] as const
export const TELEMETRY_STATUSES = ['quiet', 'findings', 'unavailable'] as const

const Instant = z.iso.datetime({ offset: true })

/**
 * One product's telemetry for a window, read against its code. `cwd` is a read-only checkout of `ref`. `ship` is the commit
 * a probe run follows (null for the weekly run). `services` is a `service.name` list; empty means every service whose
 * `service.namespace` equals the product. `open` are the product's open Issues, so a fault already filed is not found again.
 */
export const TelemetryReviewRequest = z.object({
  /** the project name */
  product: z.string().min(1).max(200),
  repo: z
    .string()
    .regex(/^[A-Za-z0-9._/-]+$/)
    .min(1)
    .max(200),
  cwd: z.string().min(1).max(1_000),
  ref: z.string().min(7).max(64),
  window: z.object({ from: Instant, to: Instant }),
  trigger: z.enum(TELEMETRY_TRIGGERS),
  ship: z.object({ commit: z.string().min(7).max(64), at: Instant }).nullable(),
  services: z.array(z.string().min(1).max(200)).max(20),
  open: z.array(z.object({ id: IssueId, title: z.string().min(1).max(500) })).max(40),
  /** the most findings the factory will file; the workflow returns its best, no more */
  max: z.number().int().min(1).max(10),
  /** the per-run spend cap in US dollars */
  maxCostUsd: z.number().positive(),
  /** path prefixes or areas the product's upkeep plan excludes; no finding touches one */
  noGos: z.array(z.string().min(1).max(300)).max(20),
  /** the upkeep plan's bound: no route above `factor` times its `medianDays`-day median for `reads` daily reads */
  bound: z
    .object({
      factor: z.number().min(1.1).max(100),
      medianDays: z.number().int().min(1).max(28),
      reads: z.number().int().min(1).max(7),
    })
    .nullable()
    .optional(),
})

/** A ClickStack tool call that shows the finding again. */
export const TelemetryQuery = z.object({
  tool: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()),
})

export const TelemetryFigure = z.object({
  name: Line,
  before: z.number(),
  after: z.number(),
  unit: z.string().min(1).max(40),
  window: Line,
})

export const TelemetryFinding = z
  .object({
    type: z.enum(TELEMETRY_FINDING_TYPES),
    title: Line,
    /** the query ids cited and what they returned */
    evidence: Text,
    query: TelemetryQuery.nullable(),
    figure: TelemetryFigure.nullable(),
    onset: z.object({ at: Instant, commit: z.string().min(7).max(64).nullable() }).nullable(),
    /** files or areas a fix touches; at least one for a fix */
    paths: z.array(z.string().min(1).max(300)).max(20),
    /** what to change */
    ask: Text,
    severity: z.enum(TELEMETRY_SEVERITIES),
  })
  .refine((finding) => finding.type !== 'fix' || finding.paths.length > 0, {
    message: 'a fix names at least one path',
    path: ['paths'],
  })

export const TelemetryReviewAnswer = z
  .object({
    status: z.enum(TELEMETRY_STATUSES),
    findings: z.array(TelemetryFinding).max(10),
    /** what was read */
    read: z.object({
      services: z.array(z.string().min(1).max(200)).max(20),
      queries: z.number().int().min(0).max(1_000),
    }),
    /** one line; "telemetry unavailable: ..." when the model run failed */
    reason: Line,
  })
  .refine((answer) => (answer.status === 'findings') === answer.findings.length > 0, {
    message: 'status findings holds findings, quiet and unavailable hold none',
    path: ['findings'],
  })

// ---- factory-throughput ---------------------------------------------------------------------------------------------------

export const THROUGHPUT_ITEM_KINDS = ['file', 'next-lever', 'revert-ask', 'mute-finder', 'owner-report'] as const

/** A repo, KPI or unit goes into the workflow's prompt and into comparisons: plain characters, no prose rides on it. */
const PlainName = z
  .string()
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/% -]*$/, 'a plain name')
const ShortText = z.string().max(300)
const At = z.string().max(40)
const Direction = z.enum(['up', 'down'])

/** One measured figure of the packet: the only numbers an item may start from. */
const PacketFigure = z.object({ kpi: PlainName, value: z.number(), unit: PlainName })

/**
 * What the factory builds in code from its own reads and hands the Throughput Engineer's workflow (`agw factory-throughput`).
 * Every list may be left out. Texts are data; `repos` and their checkouts are the factory's routing. The CLI reads this whole
 * object from stdin as the workflow's one `packet` property.
 */
export const ThroughputReviewRequest = z.object({
  at: At,
  /** the last run, which `deploys` count from */
  since: At.optional(),
  repos: z
    .array(z.object({ repo: PlainName, checkout: CheckoutPath }))
    .min(1)
    .max(40),
  candidates: z
    .array(
      z.object({
        repo: PlainName,
        subject: ShortText,
        figure: PacketFigure,
        costMinutes: z.number().optional(),
        detail: z.string().max(2_000).optional(),
      }),
    )
    .max(50)
    .default([]),
  failingTests: z
    .array(z.object({ repo: PlainName, test: ShortText, path: ShortText.optional(), figure: PacketFigure }))
    .max(50)
    .default([]),
  /** the top steps of the capacity read */
  steps: z
    .array(z.object({ repo: PlainName, step: ShortText, figure: PacketFigure }))
    .max(30)
    .default([]),
  /** improvement Issues at their read-after day */
  improvements: z
    .array(
      z.object({
        repo: PlainName,
        issue: PlainName,
        title: ShortText,
        kpi: PlainName,
        unit: PlainName,
        direction: Direction,
        before: z.number(),
        target: z.number(),
        after: z.number().nullable(),
        shippedAt: At,
      }),
    )
    .max(30)
    .default([]),
  /** the factory deploys since the last run, with their changed paths */
  deploys: z
    .array(z.object({ repo: PlainName, commit: PlainName, at: At, paths: z.array(ShortText).max(50) }))
    .max(50)
    .default([]),
  /** the owner's own idle interactive sessions, for a report to him; the factory sends none yet */
  owner: z
    .object({
      idleSessions: z
        .array(z.object({ label: ShortText, ageDays: z.number().min(0), footprintMib: z.number().min(0) }))
        .max(100),
      leadFootprintMib: z.number().positive(),
      classMib: z.number().min(0).optional(),
    })
    .optional(),
})

/** One item of the answer: the guard of the workflow kept it, so its figure is one of the packet and each cite holds. */
export const ThroughputReviewItem = z.object({
  kind: z.enum(THROUGHPUT_ITEM_KINDS),
  repo: PlainName,
  title: z.string().trim().min(1).max(160),
  facts: z.string().trim().min(1).max(4_000),
  figure: z.object({ kpi: PlainName, before: z.number(), target: z.number(), unit: PlainName, direction: Direction }),
  /** each a path of the item's repo checkout (`path` or `path:line`) or a factory read command */
  cites: z.array(z.string().trim().min(1).max(1_000)).max(50),
})

/** At most five items, what the guard dropped and why, and one line of reason. */
export const ThroughputReviewAnswer = z.object({
  items: z.array(ThroughputReviewItem).max(5),
  dropped: z.array(
    z.object({ kind: z.enum(THROUGHPUT_ITEM_KINDS), repo: z.string(), title: z.string(), why: z.string() }),
  ),
  reason: z.string(),
})

// ---- the loops, as the routes show them ----------------------------------------------------------------------------------

export const LOOP_NAMES = [
  'leads',
  'planning',
  'watch',
  'checkpoints',
  'send',
  'steward',
  'triage',
  'friction',
  'hygiene',
  'screen',
  'fix-causes',
  'selfwatch',
  'ci-ledger',
  'host',
  'reaper',
  'digest',
  'errands',
  'reviews',
  'desk',
  'throughput',
  'basalt-drift',
  'telemetry-review',
  'team',
  'shifts',
  'letter',
  'asks',
  'pin',
  'mark-crops',
  'product-live',
  'worth',
  'threads',
] as const
export type LoopName = (typeof LOOP_NAMES)[number]

/**
 * The loops that judge or file work, as `GET /v1/flow-map` shows them beside the team's members: the name on screen,
 * what each does and the source or station of the map it acts on. The other loops keep the books and are not shown.
 */
export const JUDGING_LOOPS = {
  triage: {
    name: 'Triage',
    does: 'Turns a new signal into an Issue, joins it to one, or settles it.',
    actsOn: 'alerts',
  },
  screen: {
    name: 'Screen',
    does: "Reads an agent's finding or outside text before it may become work.",
    actsOn: 'agents',
  },
  steward: {
    name: 'Steward',
    does: 'For a stalled Issue, wakes the agent, requeues, delays or drops it.',
    actsOn: 'building',
  },
  errands: {
    name: 'Errand check',
    does: 'Checks whether an errand waiting for a person is still needed.',
    actsOn: 'cannot_yet',
  },
  hygiene: {
    name: 'Hygiene',
    does: 'Sweeps a repo for stale, sloppy code or docs and files findings.',
    actsOn: 'upkeep',
  },
  throughput: {
    name: 'Throughput review',
    does: 'Finds where the factory loses time and files a fix.',
    actsOn: 'upkeep',
  },
  'telemetry-review': {
    name: 'Telemetry review',
    does: "Reads a product's telemetry against its code and files faults.",
    actsOn: 'upkeep',
  },
} as const satisfies Partial<Record<LoopName, { name: string; does: string; actsOn: string }>>

export const LoopView = z
  .object({
    name: z.enum(LOOP_NAMES),
    /** the interval in ms; 0 is off (the loop runs only when asked) */
    intervalMs: z.number().int().min(0),
    /** an event kicks it, besides the clock */
    onChange: z.boolean(),
    running: z.boolean(),
    /** when the oldest pass in flight began, or null with none in flight */
    passSince: z.iso.datetime({ offset: true }).nullable(),
    /** the time of the pass in flight the watchdog counts against its limit (not the time inside an agw or MacBook call), or null with none in flight */
    passCountedMs: z.number().int().min(0).nullable(),
    /** the limit the loop states for one pass (`LoopSpec.hangMs`), or null: the default limit applies */
    hangMs: z.number().int().min(0).nullable(),
    runs: z.number().int().min(0),
    /** kicks that started a pass or marked one to run again, and kicks dropped by the loop guard */
    kicks: z.number().int().min(0),
    droppedKicks: z.number().int().min(0),
    lastStartedAt: z.iso.datetime({ offset: true }).nullable(),
    /** when the newest pass ended, ok or failed; kept across restarts, the loop is scheduled from it */
    lastPassAt: z.iso.datetime({ offset: true }).nullable(),
    lastOkAt: z.iso.datetime({ offset: true }).nullable(),
    /** why the last pass failed, while the newest pass is a failure */
    lastError: z.string().nullable(),
    /** what the last pass did, in a line */
    lastSummary: z.string().nullable(),
  })
  .meta({ id: 'LoopView' })
export type LoopView = z.infer<typeof LoopView>

export const LoopList = z.object({ loops: z.array(LoopView) }).meta({ id: 'LoopList' })

export const LoopRunReply = z
  .object({
    loop: LoopView,
    /** false when the loop is in a pass already (single-flight): the pass in flight is not started again */
    started: z.boolean(),
    summary: z.string().nullable(),
    error: z.string().nullable(),
  })
  .meta({ id: 'LoopRunReply' })
export type LoopRunReply = z.infer<typeof LoopRunReply>

export const DeskPushReply = z
  .object({
    /** false when a desk pass is running already: it is not started again, and the dialogs it pushes are the ones he gets */
    started: z.boolean(),
  })
  .meta({ id: 'DeskPushReply' })
export type DeskPushReply = z.infer<typeof DeskPushReply>

// ---- the project digest ------------------------------------------------------------------------------------------------------

/** A digest line and the Issues it is about. */
export const DigestBullet = z.strictObject({ text: Line, ids: z.array(IssueId).min(1).max(20) })

/** A project's digest as stored: built in code from its Issues (`domains/improve/digest.ts`). */
export const DigestAnswer = z.strictObject({
  headline: z.string().min(1).max(140),
  shipped: z.array(DigestBullet).max(5),
  next: z.array(DigestBullet).max(4),
  risks: z.array(DigestBullet).max(3),
  themes: z.array(z.string().min(1).max(30)).max(5),
})
export type DigestAnswer = z.infer<typeof DigestAnswer>
