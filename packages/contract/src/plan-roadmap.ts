import * as z from 'zod'
import { Measurement } from './measurement.ts'
import { ShipShown } from './quality.ts'
import { PlanDocument } from './plan-document.ts'
import { PLAN_GATE_KINDS } from './read-models.ts'

/**
 * The roadmap by plan (`GET /v1/plan-roadmap`, `read plan-roadmap`, `readPlanRoadmap` of `apps/server/src/read/plan-roadmap.ts`):
 * one entry per plan being built (not later) that has an open row, with what it builds, its phase, where it stands, what it holds and what lies
 * ahead. A work repo is on it for no caller.
 */

/** The days of closes an entry carries, today included. */
export const PLAN_ROADMAP_DAYS = 14

/**
 * Where a plan stands, the first that fits: `paused` (the owner paused it), `building` (a row is in work), `next`
 * (a row is ready, or waits on work that runs), `waits_on_you` (an owner gate stands open with nothing ahead of it, or a row waits on one that does),
 * `waiting_for_date` (what is left waits on a date), `runs_dry` (open rows, and nothing moves them). `done` is a plan with no
 * open row; no entry has it while an entry needs an open row.
 */
export const PLAN_ROADMAP_STATES = [
  'building',
  'next',
  'waits_on_you',
  'paused',
  'runs_dry',
  'waiting_for_date',
  'done',
] as const
export type PlanRoadmapState = (typeof PLAN_ROADMAP_STATES)[number]

/**
 * What a plan is at, derived and the first that fits: `paused` (the owner paused it, or every project it builds is
 * drained), `proving` (no build row is open: what is left reads what was built), `building`. `done` is a plan with no open
 * row; no entry has it while an entry needs an open row. `later` (the plan.md says it is not being built yet) is no entry's
 * either: those plans are in `later`.
 */
export const PLAN_ROADMAP_PHASES = ['later', 'building', 'proving', 'paused', 'done'] as const
export type PlanRoadmapPhase = (typeof PLAN_ROADMAP_PHASES)[number]

/**
 * Where a plan stands in one word, the first that fits (`kernel/plan-state.ts`): `later` (its plan.md says so, or the
 * owner paused it), `over` (it has rows and each Issue closed), `proving` (every open row is a measurement),
 * `building` (a row is in work or can start), `waiting`.
 */
export const PLAN_NOW_STATES = ['later', 'building', 'proving', 'waiting', 'over'] as const
/** Whom a plan waits for: `you` is the owner, `stopped` a held or stranded row, `plan` work outside this plan. */
export const PLAN_HOLDERS = ['you', 'stopped', 'plan', 'release', 'pull_request', 'date'] as const
export type PlanHolder = (typeof PLAN_HOLDERS)[number]

export const PlanNow = z.strictObject({
  state: z.enum(PLAN_NOW_STATES),
  holder: z.enum(PLAN_HOLDERS).nullable(),
  /** waiting: since when the holding wait stands; over: the last close among its rows */
  since: z.string().nullable().describe('an ISO timestamp'),
  /** waiting: the earliest known date; proving: the latest date of its measurements */
  until: z.string().nullable().describe('an ISO timestamp'),
  /** one line of English, built in code, at most 160 characters */
  sentence: z.string().max(160),
})
export type PlanNow = z.infer<typeof PlanNow>

/** The documents a card carries at most; `documentCount` says how many there are. */
export const PLAN_CARD_DOCUMENTS = 20

/** One open read row of a plan: the figure it measures and when it is read. */
export const PlanRoadmapMeasure = z.strictObject({
  /** the row's key */
  row: z.string(),
  /** the row's `measures`; its title when it came from the `read` template and names none */
  figure: z.string(),
  /** its latest date; null when none is known */
  at: z.string().nullable().describe('an ISO timestamp'),
})
export type PlanRoadmapMeasure = z.infer<typeof PlanRoadmapMeasure>

/** What lies ahead of a plan: a gate or a date that holds one of its rows. */
export const PlanRoadmapMark = z.strictObject({
  kind: z.enum(PLAN_GATE_KINDS),
  /** the row's key; null for a row with none */
  row: z.string().nullable(),
  title: z.string(),
  short: z.string(),
  /** when it ends: the date of a date gate or of a days wait whose blocker closed; for an owner gate the day its default is taken; null when not known */
  at: z.string().nullable().describe('an ISO timestamp'),
  /** a days wait whose blocker is still open: the days it lasts after the blocker closes; null for any other mark */
  days: z.number().int().min(1).nullable(),
  /** the owner's question, the release or the pull request the gate names */
  ref: z.string().nullable(),
  /** an owner gate's default answer, taken at `at` when nobody answers */
  default: z.string().nullable(),
})
export type PlanRoadmapMark = z.infer<typeof PlanRoadmapMark>

/** The chunk a plan row's key falls in: its second segment, or the name a plan.md gives a group of segments. */
export function chunkOfKey(chunks: Readonly<Record<string, readonly string[]>>, key: string): string {
  const parts = key.split('-')
  const segment = parts[1] ?? parts[0] ?? key
  return Object.entries(chunks).find(([, segments]) => segments.includes(segment))?.[0] ?? segment
}

export const PlanRoadmapChunk = z.strictObject({
  /** a plan.md chunk name, else the second segment of the row keys */
  name: z.string(),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
})
export type PlanRoadmapChunk = z.infer<typeof PlanRoadmapChunk>

/** What a step of a plan is, in the order a plan's bar draws them. */
export const PLAN_STEP_KINDS = ['shipped', 'stuck', 'at_work', 'can_start', 'cannot_yet'] as const
export type PlanStepKind = (typeof PLAN_STEP_KINDS)[number]

/** What decides when a plan ends; `unknown`: nothing says it yet, and `why` names what. */
export const PLAN_END_BY = ['pace', 'date', 'chain', 'unknown'] as const
export type PlanEndBy = (typeof PLAN_END_BY)[number]

/** When a plan ends, the same on every page (`kernel/plan-end.ts`). An estimate, never a promise. */
export const PlanEnd = z.strictObject({
  endsAt: z.string().nullable().describe('an ISO timestamp'),
  hoursLeft: z.number().min(0).nullable(),
  by: z.enum(PLAN_END_BY),
  /** why no end can be said; null where `endsAt` stands */
  why: z.string().nullable(),
})
export type PlanEnd = z.infer<typeof PlanEnd>

/** One build step of a plan. `can_start`: only a free agent of the host is missing; every other wait is `cannot_yet`. */
export const PlanStep = z.strictObject({
  /** the row's key; null for a row with none */
  key: z.string().nullable(),
  issue: z.number().int().nullable(),
  /** what names it beside its mark; absent where the read holds no title */
  title: z.string().optional(),
  /** its short name, beside the title */
  short: z.string().optional(),
  kind: z.enum(PLAN_STEP_KINDS),
  /** the end hangs on it: on the longest chain or the date; absent on every other step */
  decides: z.boolean().optional(),
})
export type PlanStep = z.infer<typeof PlanStep>

export const PlanRoadmapEntry = z.strictObject({
  /** `<project>/<plan>`; `<project>/plan.yaml` is a project's legacy plan file */
  plan: z.string(),
  product: z.string(),
  /** the plan.md title; a legacy plan file is named by its product, a plan whose title is not stored yet by its folder */
  title: z.string(),
  /** the plan.md `name`; `title` where it names none */
  name: z.string(),
  /** the projects the plan builds (`about` of plan.md, else its own project); a work project is left out */
  about: z.array(z.string()),
  /** the names of `about` no project has */
  unknownAbout: z.array(z.string()),
  /** the plan.md `outcome`; null when it says none */
  outcome: z.string().nullable(),
  now: PlanNow,
  phase: z.enum(PLAN_ROADMAP_PHASES),
  /** the plan itself is paused, which Go on undoes; `phase` reads paused under a queue drain too. Absent from an older server */
  paused: z.boolean().optional(),
  /** the build rows done, of `buildTotal`: every counted row but the read rows (a legacy plan: all) */
  built: z.number().int().min(0),
  buildTotal: z.number().int().min(0),
  /** the build rows, `buildTotal` of them, `built` of them shipped, in the order of `PLAN_STEP_KINDS` */
  steps: z.array(PlanStep),
  /** how many agents the plan runs at once: the most open build steps no wait puts one after another, at most the places of their repos */
  atOnce: z.number().int().min(0),
  /** the plan.md `not_looked_at`; absent where it says none */
  notLookedAt: z.string().optional(),
  /** while proving, the latest date of `measures`; else null */
  proofDate: z.string().nullable().describe('an ISO timestamp'),
  /** the open read rows */
  measures: z.array(PlanRoadmapMeasure),
  state: z.enum(PLAN_ROADMAP_STATES),
  /** the rows that count: a row whose Issue closed without shipping is in none of them; a legacy plan counts its Issues */
  rows: z.strictObject({
    done: z.number().int().min(0),
    inWork: z.number().int().min(0),
    /** not started: ready, or waiting on a row, a date, a gate or the owner */
    waiting: z.number().int().min(0),
    held: z.number().int().min(0),
    total: z.number().int().min(0),
  }),
  /** in the order of the first row key of each; none for a legacy plan */
  chunks: z.array(PlanRoadmapChunk),
  /** rows closed shipped per UTC day, the last 14 days, oldest first, today last */
  closed: z.array(z.strictObject({ day: z.string().describe('a UTC day, YYYY-MM-DD'), rows: z.number().int().min(0) })),
  end: PlanEnd,
  /** a paused plan none of whose steps has begun: when it would end if it started now */
  ifStarted: PlanEnd.optional(),
  /** what comes next, in one short line made by code */
  next: z.string(),
  /**
   * What the plan waits on while no row of it is being built: `watch` (every row in work is an Issue in its Watch), `date` (every
   * open row is a dated read) or `programme` (an open row waits on a row outside the plan); null while a row is in work or ready,
   * for a plan that waits on the owner or is paused, and for any other plan (one that runs dry with no reason named, a dated read beside a held row).
   */
  pending: z.enum(['watch', 'date', 'programme']).nullable(),
  /** the gates and dates ahead, the dated ones first by date */
  marks: z.array(PlanRoadmapMark),
  /** the id of the initiative that names the plan; null when none does */
  initiative: z.string().nullable(),
  /** the newest documents of the plan, at most PLAN_CARD_DOCUMENTS, of `documentCount` */
  documents: z.array(PlanDocument),
  documentCount: z.number().int().min(0),
})
export type PlanRoadmapEntry = z.infer<typeof PlanRoadmapEntry>

/** Whether a finished plan reached what it measured. */
export const PLAN_VERDICTS = ['met', 'missed', 'unclear', 'not_measured'] as const
export type PlanVerdict = (typeof PLAN_VERDICTS)[number]
export const PLAN_VERDICT_WORDS: Record<PlanVerdict, string> = {
  met: 'met',
  missed: 'missed',
  unclear: 'unclear',
  not_measured: 'not measured',
}

export const PLAN_CARD_PICTURES = 3

/** What a finished plan came to, from the record (`read/plan-closing.ts`). What he has now is its `outcome`. */
export const PlanClosingCard = z.strictObject({
  /** missed: a figure was missed or a build row dropped or cancelled; not_measured: it has no measurement row */
  verdict: z.enum(PLAN_VERDICTS),
  /** every stored figure of its measurement rows */
  figures: z.array(Measurement),
  /** rows dropped or cancelled, and measurement rows that stored no figure */
  notReached: z.array(
    z.strictObject({
      title: z.string(),
      short: z.string(),
      why: z.enum(['dropped', 'cancelled', 'not_measured']),
      reason: z.string().nullable(),
    }),
  ),
  /** open Issues that joined the plan without being a row */
  elsewhere: z.array(z.strictObject({ issue: z.string(), title: z.string(), short: z.string() })),
  /** open Errands and Decisions of its Issues */
  left: z.array(z.strictObject({ kind: z.enum(['errand', 'decision']), issue: z.string(), text: z.string() })),
  /** the Issues whose last accepted ship kept a picture, the newest ship first */
  pictures: z
    .array(ShipShown.omit({ picture: true }).extend({ issue: z.string(), title: z.string(), short: z.string() }))
    .max(PLAN_CARD_PICTURES)
    .default([]),
})
export type PlanClosingCard = z.infer<typeof PlanClosingCard>

/** A plan that finished lately: active, no open row, its last row closed within PLAN_ROADMAP_DAYS days. */
export const PlanRoadmapDone = z.strictObject({
  /** `<project>/<plan>` */
  plan: z.string(),
  product: z.string(),
  /** the plan.md `name`, else its title, else its folder */
  name: z.string(),
  outcome: z.string().nullable(),
  now: PlanNow,
  card: PlanClosingCard,
  /** its Issues that closed shipped, follow-ups included */
  shipped: z.number().int().min(0),
  /** its build rows done, of `total`: the count a chat's row gives for it (`ThreadChatPlan`) */
  built: z.number().int().min(0),
  total: z.number().int().min(0),
  /** when its last row closed (its last Issue, for a plan with no row file) */
  at: z.string().describe('an ISO timestamp'),
  /** as on an entry */
  documents: z.array(PlanDocument),
  documentCount: z.number().int().min(0),
  /** the id of the initiative that names the plan; null when none does */
  initiative: z.string().nullable(),
})
export type PlanRoadmapDone = z.infer<typeof PlanRoadmapDone>

/** A finished plan's count, as its chat row gives it: its build rows done; a plan with none counts what it shipped. */
export const doneCount = ({
  built,
  total,
  shipped,
}: Pick<PlanRoadmapDone, 'built' | 'total' | 'shipped'>): { built: number; total: number } =>
  total > 0 ? { built, total } : { built: shipped, total: shipped }

/** The months aimed at (`YYYY-MM`): a target, never a gate. */
export const PlanRoadmapWindow = z.strictObject({ from: z.string(), to: z.string().nullable() })
export type PlanRoadmapWindow = z.infer<typeof PlanRoadmapWindow>

/** A plan in phase later: its plan.md says it is not being built yet. It is in no entry and in no count. */
export const PlanRoadmapLater = z.strictObject({
  /** `<project>/<plan>` */
  plan: z.string(),
  product: z.string(),
  /** the plan.md `name`, else its title cut to a line */
  name: z.string(),
  /** the projects the plan builds (`about` of plan.md, else its own project); a work project is left out */
  about: z.array(z.string()),
  outcome: z.string().nullable(),
  now: PlanNow,
  window: PlanRoadmapWindow.nullable(),
  /** what it waits for, in words */
  when: z.string().nullable(),
  /** the plans it waits for; a work project's is left out */
  after: z.array(z.string()),
  /** what ends the phase: `after` once those plans are built, else the owner takes the block out of plan.md */
  releasedBy: z.enum(['after', 'owner']),
  /** its open row files */
  rows: z.number().int().min(0),
  /** the id of the initiative that names it; null when none does */
  initiative: z.string().nullable(),
})
export type PlanRoadmapLater = z.infer<typeof PlanRoadmapLater>

/** What the plans of a group came to, from the card of each. */
export const PlanGroupCard = z.strictObject({
  /** missed if one plan is missed, else unclear if one is, else met */
  verdict: z.enum(['met', 'missed', 'unclear']),
  /** only the plans that are missed or unclear or leave something for him */
  plans: z.array(z.strictObject({ plan: z.string(), name: z.string(), card: PlanClosingCard })),
  /** the other plans, counted */
  rest: z.number().int().min(0),
})
export type PlanGroupCard = z.infer<typeof PlanGroupCard>

/**
 * An initiative (`docs/roadmap/<slug>.md`), a group of plans toward one outcome: where it stands as one, from the states
 * of its plans (`kernel/plan-state.ts`), and each plan. `built` and `total` count build rows, finished plans included
 * however long ago they finished.
 */
export const PlanRoadmapInitiative = z.strictObject({
  /** `<project>/<slug>` */
  id: z.string(),
  name: z.string(),
  outcome: z.string(),
  window: PlanRoadmapWindow.nullable(),
  now: PlanNow,
  built: z.number().int().min(0),
  total: z.number().int().min(0),
  /** how many of its plans are over */
  over: z.number().int().min(0),
  /** once it is over, the last close among its plans; else null, and null where none is known */
  overAt: z.string().nullable().describe('an ISO timestamp'),
  /** once it is over and still on the page; else null */
  card: PlanGroupCard.nullable(),
  /** first to last; a work project's plan is left out */
  plans: z.array(
    z.strictObject({
      plan: z.string(),
      name: z.string(),
      phase: z.enum(PLAN_ROADMAP_PHASES),
      state: z.enum(PLAN_NOW_STATES),
      built: z.number().int().min(0),
      total: z.number().int().min(0),
    }),
  ),
})
export type PlanRoadmapInitiative = z.infer<typeof PlanRoadmapInitiative>

export const PlanRoadmapModel = z
  .strictObject({
    at: z.string().describe('an ISO timestamp'),
    /** the plans of the slate that are active, hold no open row and whose last row closed within PLAN_ROADMAP_DAYS days; none drawn as an entry */
    doneRecently: z.number().int().min(0),
    /** those plans, the latest finished first: `doneRecently` is their number */
    recent: z.array(PlanRoadmapDone),
    /**
     * Per project, the rows of the active plans that are not filed yet, by the project each row builds: the work planned
     * beyond what is filed. A paused or drained plan's rows are in none of them. Projects by name.
     */
    planned: z.array(z.strictObject({ project: z.string(), rows: z.number().int().min(1) })),
    /** the plans with an open row, in the owner's order: the ranked plans first, then the rest by name */
    entries: z.array(PlanRoadmapEntry),
    /** the plans in phase later, by their place in an initiative, then window, then name */
    later: z.array(PlanRoadmapLater),
    /** the initiatives, by id */
    initiatives: z.array(PlanRoadmapInitiative),
    /** plans left out of `entries`; no plan is, so it is empty */
    folded: z.strictObject({
      count: z.number().int().min(0),
      /** each of them, with its title and rows, for a card that names it */
      items: z.array(
        z.strictObject({
          plan: z.string(),
          title: z.string(),
          rows: z.strictObject({ done: z.number().int().min(0), total: z.number().int().min(0) }),
          /** its next date; null when none is known */
          next: z.string().nullable().describe('an ISO timestamp'),
        }),
      ),
      /** the earliest date any of them waits for; null when none is known */
      next: z.string().nullable().describe('an ISO timestamp'),
      plans: z.array(z.string()),
    }),
  })
  .meta({ id: 'PlanRoadmapModel' })
export type PlanRoadmapModel = z.infer<typeof PlanRoadmapModel>

/** `view=short`: the roadmap without each plan's steps and without the folded plans' rows, for a reader that draws no bar. */
export const PlanRoadmapShort = PlanRoadmapModel.omit({ entries: true, folded: true })
  .extend({
    entries: z.array(PlanRoadmapEntry.omit({ steps: true })),
    folded: PlanRoadmapModel.shape.folded.omit({ items: true }),
  })
  .meta({ id: 'PlanRoadmapShort' })
export type PlanRoadmapShort = z.infer<typeof PlanRoadmapShort>

/** What the route answers. The full model stands first: the short one first, zod would strip the steps of a full answer. */
export const PlanRoadmapServed = z.union([PlanRoadmapModel, PlanRoadmapShort]).meta({ id: 'PlanRoadmapServed' })
export type PlanRoadmapServed = z.infer<typeof PlanRoadmapServed>

/**
 * The groups that have a line of their own, whose plans then stand nowhere else: not a later one, and one that is over
 * only for PLAN_ROADMAP_DAYS days after its date. The `now?.` is for an answer a page kept from before groups had a state.
 */
export const shownPlanGroups = (model: Pick<PlanRoadmapModel, 'at' | 'initiatives'>): PlanRoadmapInitiative[] => {
  const since = Date.parse(model.at) - PLAN_ROADMAP_DAYS * 86_400_000
  return model.initiatives.filter(({ now, overAt }) => {
    if (!now || now.state === 'later') return false
    return now.state !== 'over' || (overAt !== null && Date.parse(overAt) >= since)
  })
}

/** The plans that stand in the line of a shown group. */
export const groupedPlans = (model: Pick<PlanRoadmapModel, 'at' | 'initiatives'>): ReadonlySet<string> =>
  new Set(shownPlanGroups(model).flatMap((one) => one.plans.map((plan) => plan.plan)))
