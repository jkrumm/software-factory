import * as z from 'zod'
import { SHELVED_HISTORY_KIND } from './capacity.ts'
import { PRODUCT_HEALTH, type ProductHealthKind } from './product-health.ts'
import { REASON_ENDERS, type ReasonEnder, type ReasonKind, REASONS } from './reasons.ts'

/**
 * The roadmap: one row per product with its plan strip, horizon and health (`GET /v1/roadmap`, `readRoadmap` of
 * `apps/server/src/read/roadmap.ts`). The board, the headline and the CLI's words for agents read this one answer.
 * Work repos are never on it, for any caller.
 */

const HEALTH_KINDS = Object.keys(PRODUCT_HEALTH) as [ProductHealthKind, ...ProductHealthKind[]]

/** The one line that starts a planning session: `<PLAN_COMMAND> <product>`. */
export const PLAN_COMMAND = '/plan'

/**
 * Who ends a root wait. `REASONS` is a `Record` over every kind, so a new kind cannot miss a row here. `owner_gate` is an
 * Issue held by an open owner gate: a queue reason `gate` ends by itself, the owner's answer only with him.
 */
export const rootKindOf = (reason: ReasonKind | 'owner_gate'): ReasonEnder =>
  reason === 'owner_gate' ? 'you' : REASONS[reason].ends

/** What kind of root a wait walks to, in the order a root is classed: the first that applies (`read ready`). */
export const READY_CLASSES = ['work', 'gate', 'owner', 'held', 'stranded'] as const
export type ReadyClass = (typeof READY_CLASSES)[number]

/**
 * The class of a root Issue by the reason it stands under. A `Record` over every kind, so a new kind cannot miss a row;
 * a stall is `held`: nothing in the graph moves it.
 */
const REASON_CLASS: Record<ReasonKind, ReadyClass> = {
  settling: 'work',
  finalizing: 'work',
  unknown_project: 'work',
  doctor: 'work',
  drain: 'stranded',
  plan_paused: 'stranded',
  [SHELVED_HISTORY_KIND]: 'stranded',
  plan_later: 'stranded',
  chain: 'work',
  line: 'work',
  load: 'work',
  memory: 'work',
  boot: 'work',
  disk: 'work',
  tests: 'work',
  aim: 'work',
  claim: 'work',
  lane: 'work',
  window: 'work',
  none: 'work',
  date: 'gate',
  gate: 'gate',
  spec: 'owner',
  cap: 'work',
  working: 'work',
  timer: 'gate',
  decision: 'owner',
  review: 'owner',
  errand: 'owner',
  // his own pause stops it like a paused plan: it never waits for him
  paused: 'stranded',
  dependency: 'work',
  external: 'gate',
  release: 'gate',
  wall: 'gate',
  unreported: 'held',
  blocked: 'held',
  lead_gone: 'held',
  regressed: 'held',
  watching: 'work',
}
export const rootClassOf = (reason: ReasonKind): ReadyClass => REASON_CLASS[reason]

/** The wait that holds the most of a product's rows and Issues. */
export const RoadmapRoot = z.strictObject({
  /** who ends it */
  kind: z.enum(REASON_ENDERS),
  /** an Issue's id, a plan row's `project:key`, or `switch:<project>` for a drain (`switch:` the whole queue's) */
  ref: z.string(),
  title: z.string(),
  short: z.string(),
  /** how long it has stood; null for a plan row not yet filed */
  ageMs: z.number().int().min(0).nullable(),
  /** the product's plan rows not yet filed that wait behind it */
  holdsRows: z.number().int().min(0),
  /** the product's open Issues that wait behind it; for a drain, those it keeps out too */
  holdsIssues: z.number().int().min(0),
  /** the root in one line, built in code */
  words: z.string(),
  /** only when an owner gate holds the root Issue: what `factory gate answer` takes, and the answer taken without him */
  gate: z
    .strictObject({
      /** `gate_<n>` */
      id: z.string(),
      default: z.string().nullable(),
      /** when the default is taken; null with no default or no date */
      defaultAt: z.string().nullable(),
    })
    .optional(),
})
export type RoadmapRoot = z.infer<typeof RoadmapRoot>

/** The row that starts next: the first ready Issue of a plan row in queue order, else the first row due to be filed. */
export const RoadmapNext = z.strictObject({
  /** `project:key` */
  key: z.string(),
  title: z.string(),
  short: z.string(),
  state: z.enum(['ready', 'filable']),
})
export type RoadmapNext = z.infer<typeof RoadmapNext>

/**
 * A product that needs planning: it runs dry (`runsDry`), its plan has no open row (`noPlan`), its next work is a later
 * plan (`later`), or a later plan's window has opened (`window`).
 */
export const RoadmapToPlan = z.strictObject({
  product: z.string(),
  health: z.enum(['runsDry', 'noPlan', 'later', 'window']),
  /** the figure that says why */
  why: z.string(),
  /** the line that starts planning it; for a later plan the line that releases it */
  start: z.string(),
})
export type RoadmapToPlan = z.infer<typeof RoadmapToPlan>

/**
 * Where each row of a product's plans stands. A row counts once, in the first class that fits: `done` (its Issue closed
 * shipped: done, healed or shipped elsewhere); `inWork` (its Issue is running or checking); `held` (the row is held, or its
 * Issue is held on purpose: a switch, a date, another Issue, a Spec); `onYou` (its Issue waits on a person or on an open owner
 * gate, or it waits on the factory or only on another Issue behind a root that ends with the owner); `ready` (its
 * Issue is ready, or the row is due to be filed); `waitingFactory` (it waits on another row, a clock, an unknown repo, or
 * its Issue waits on the factory or a clock). A row whose Issue closed without shipping (dropped, cancelled) is in no class:
 * it holds nothing and is not counted. Rows that left the plan file are not in the strip: `plan.done` adds them.
 */
export const RoadmapStrip = z.strictObject({
  done: z.number().int().min(0),
  inWork: z.number().int().min(0),
  ready: z.number().int().min(0),
  waitingFactory: z.number().int().min(0),
  onYou: z.number().int().min(0),
  held: z.number().int().min(0),
})
export type RoadmapStrip = z.infer<typeof RoadmapStrip>

export const RoadmapWeekDay = z.strictObject({
  day: z.string().describe('a UTC day, YYYY-MM-DD'),
  planned: z.number().int().min(0),
  upkeep: z.number().int().min(0),
})
export type RoadmapWeekDay = z.infer<typeof RoadmapWeekDay>

export const RoadmapHorizon = z.strictObject({
  /** days of planned supply as the horizon (`read/horizon.ts`) reads them; null when the product holds none */
  days: z.number().min(0).nullable(),
  /** ready and work-blocked Issues of its plans */
  supply: z.number().int().min(0),
  /** every Issue shipped in the last 7 times 24 hours; the row's own `shipped7d` counts 7 UTC days */
  shipped7d: z.number().int().min(0),
  /** the horizon is past the top of the bar */
  offScale: z.boolean(),
})
export type RoadmapHorizon = z.infer<typeof RoadmapHorizon>

/** The open rows that wait on a date, apart from the runnable horizon: how many, and the next date ahead among them. */
export const RoadmapDated = z.strictObject({
  rows: z.number().int().min(0),
  /** an ISO instant, null with none ahead */
  next: z.string().nullable(),
})
export type RoadmapDated = z.infer<typeof RoadmapDated>

export const RoadmapProduct = z.strictObject({
  name: z.string(),
  /** the product's repos, then the repos its plan rows file in */
  repos: z.array(z.string()),
  /** the projects whose plan holds the product's open rows */
  homeProjects: z.array(z.string()),
  plan: z.strictObject({
    /** rows shipped, those that left the plan file included */
    done: z.number().int().min(0),
    /** shipped rows and open rows, those that left the plan file included */
    total: z.number().int().min(0),
    /** `done/total` */
    label: z.string(),
    strip: RoadmapStrip,
  }),
  /** runnable days only: the supply and the chain of Issues that can run now; the dated rows are `dated` */
  horizon: RoadmapHorizon,
  dated: RoadmapDated,
  /** the last 7 UTC days, oldest first */
  week: z.array(RoadmapWeekDay),
  /** Issues shipped in the last 7 days, planned and upkeep */
  shipped7d: z.number().int().min(0),
  /** of those, the ones a plan row made */
  planned7d: z.number().int().min(0),
  /** planned over shipped in the last 7 days; null when nothing shipped */
  plannedShare: z.number().min(0).max(1).nullable(),
  health: z.enum(HEALTH_KINDS),
  /** null when nothing of the product waits behind another wait */
  root: RoadmapRoot.nullable(),
  /** null when no row is ready or due */
  next: RoadmapNext.nullable(),
})
export type RoadmapProduct = z.infer<typeof RoadmapProduct>

/** The products of a group with no open row: counted, named and shipped, not drawn. */
export const RoadmapFolded = z.strictObject({
  count: z.number().int().min(1),
  names: z.array(z.string()),
  shipped7d: z.number().int().min(0),
  planned7d: z.number().int().min(0),
  plannedShare: z.number().min(0).max(1).nullable(),
})
export type RoadmapFolded = z.infer<typeof RoadmapFolded>

export const RoadmapGroup = z.strictObject({
  /** the owner's Herdr group label */
  group: z.string(),
  /** products with an open row, the most open rows first */
  products: z.array(RoadmapProduct),
  folded: RoadmapFolded.nullable(),
})
export type RoadmapGroup = z.infer<typeof RoadmapGroup>

export const RoadmapModel = z
  .strictObject({
    at: z.string().describe('an ISO timestamp'),
    /** the days of supply a plan keeps ready at home and away, and the top of the horizon bar */
    target: z.strictObject({ home: z.number(), away: z.number(), scaleDays: z.number() }),
    /** the horizon's figure in all: what the headline reads */
    fleet: RoadmapHorizon.omit({ offScale: true }),
    /** in the order of the owner's Herdr groups; a group with no product is left out */
    groups: z.array(RoadmapGroup),
    /** the products to plan, in group order */
    toPlan: z.array(RoadmapToPlan),
  })
  .meta({ id: 'RoadmapModel' })
export type RoadmapModel = z.infer<typeof RoadmapModel>
