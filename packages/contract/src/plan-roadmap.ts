import * as z from 'zod'
import { PLAN_GATE_KINDS } from './read-models.ts'

/**
 * The roadmap by plan (`GET /v1/plan-roadmap`, `read plan-roadmap`, `readPlanRoadmap` of `apps/server/src/read/plan-roadmap.ts`):
 * one entry per plan that has an open row, with what it builds, its phase, where it stands, what it holds and what lies
 * ahead. A work repo is on it for no caller.
 */

/** The days of closes an entry carries, today included. */
export const PLAN_ROADMAP_DAYS = 14

/**
 * Where a plan stands, the first that fits: `paused` (the owner paused or shelved it), `building` (a row is in work), `next`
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
 * What a plan is at, derived and the first that fits: `paused` (the owner paused or shelved it, or every project it builds is
 * drained), `proving` (no build row is open: what is left reads what was built), `building`. `done` is a plan with no open
 * row; no entry has it while an entry needs an open row.
 */
export const PLAN_ROADMAP_PHASES = ['building', 'proving', 'paused', 'done'] as const
export type PlanRoadmapPhase = (typeof PLAN_ROADMAP_PHASES)[number]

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

export const PlanRoadmapChunk = z.strictObject({
  /** a plan.md chunk name, else the second segment of the row keys */
  name: z.string(),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
})
export type PlanRoadmapChunk = z.infer<typeof PlanRoadmapChunk>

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
  phase: z.enum(PLAN_ROADMAP_PHASES),
  /** the build rows done, of `buildTotal`: every counted row but the read rows (a legacy plan: all) */
  built: z.number().int().min(0),
  buildTotal: z.number().int().min(0),
  /** while proving, the latest date of `measures`; else null */
  proofDate: z.string().nullable().describe('an ISO timestamp'),
  /** the open read rows */
  measures: z.array(PlanRoadmapMeasure),
  /** the plan is shelved (its state is `paused`) */
  shelved: z.boolean(),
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
  /** the remaining critical path in days: the longest chain of the open rows by the median working time of each seat, with the dates and days waits on it; null when unknown (paused, a row held, an owner gate with no default date) */
  estimateDays: z.number().min(0).nullable(),
  /**
   * What the plan waits on while no row of it is being built: `watch` (every row in work is an Issue in its Watch), `date` (every
   * open row is a dated read) or `programme` (an open row waits on a row outside the plan); null while a row is in work or ready,
   * for a plan that waits on the owner or is paused, and for any other plan (one that runs dry with no reason named, a dated read beside a held row).
   */
  pending: z.enum(['watch', 'date', 'programme']).nullable(),
  /** the gates and dates ahead, the dated ones first by date */
  marks: z.array(PlanRoadmapMark),
})
export type PlanRoadmapEntry = z.infer<typeof PlanRoadmapEntry>

/** A plan that finished lately: active, no open row, its last Issue closed within PLAN_ROADMAP_DAYS days. */
export const PlanRoadmapDone = z.strictObject({
  /** `<project>/<plan>` */
  plan: z.string(),
  product: z.string(),
  /** the plan.md `name`, else its title, else its folder */
  name: z.string(),
  outcome: z.string().nullable(),
  /** its Issues that closed shipped */
  shipped: z.number().int().min(0),
  /** when its last Issue closed */
  at: z.string().describe('an ISO timestamp'),
})
export type PlanRoadmapDone = z.infer<typeof PlanRoadmapDone>

export const PlanRoadmapModel = z
  .strictObject({
    at: z.string().describe('an ISO timestamp'),
    /** the plans of the slate that are active, hold no open row and whose last Issue closed within PLAN_ROADMAP_DAYS days; none drawn as an entry */
    doneRecently: z.number().int().min(0),
    /** those plans, the latest finished first: `doneRecently` is their number */
    recent: z.array(PlanRoadmapDone),
    /**
     * Per project, the rows of the active plans that are not filed yet, by the project each row builds: the work planned
     * beyond what is filed. A paused, shelved or drained plan's rows are in none of them. Projects by name.
     */
    planned: z.array(z.strictObject({ project: z.string(), rows: z.number().int().min(1) })),
    /** the plans with an open row, in the owner's order: the ranked plans first, then the rest by name */
    entries: z.array(PlanRoadmapEntry),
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
