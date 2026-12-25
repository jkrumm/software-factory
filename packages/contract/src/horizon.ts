import * as z from 'zod'

/**
 * The horizon: the days of planned supply, per product and in all (`GET /v1/horizon`, in `GET /v1/pulse`), and the
 * slate as a table (`GET /v1/plans`). Supply is the plans' ready and work-blocked Issues; it promises no date.
 */

/** The window the shipped rate and the working minutes are measured over. */
export const HORIZON_WINDOW_DAYS = 7

/**
 * The one horizon formula: supply over the Issues shipped a day in the last 7 days, floored by the critical path. With
 * nothing shipped the rate is one Issue in the window.
 */
export function horizonOf(input: { supply: number; shipped7d: number; criticalPathDays: number }): number {
  const bySupply = (input.supply * HORIZON_WINDOW_DAYS) / Math.max(input.shipped7d, 1)
  return Math.round(Math.max(bySupply, input.criticalPathDays) * 100) / 100
}

const count = z.number().int().min(0)
const days = z.number().min(0)

export const HorizonFigure = z.strictObject({
  /** days of planned supply (`horizonOf`) */
  days,
  /** ready and work-blocked Issues of the plans */
  supply: count,
  ready: count,
  workBlocked: count,
  /** every Issue shipped in the last 7 days, planned or not */
  shipped7d: count,
  /** the longest remaining chain, each Issue at its seat tier's median working time; a date wait adds nothing */
  criticalPathDays: days,
  /** why it reads 0; null when it does not */
  why: z.string().nullable(),
})
export type HorizonFigure = z.infer<typeof HorizonFigure>

export const HorizonProduct = HorizonFigure.extend({ product: z.string() })
export type HorizonProduct = z.infer<typeof HorizonProduct>

export const HorizonFigures = z.strictObject({
  all: HorizonFigure,
  products: z.array(HorizonProduct),
})
export type HorizonFigures = z.infer<typeof HorizonFigures>

export const HorizonModel = HorizonFigures.extend({
  at: z.string().describe('an ISO timestamp'),
  /** false: the queue reasons were not read, so a held Issue may count as ready */
  queueRead: z.boolean(),
}).meta({ id: 'HorizonModel' })
export type HorizonModel = z.infer<typeof HorizonModel>

export const PlanListEntry = z.strictObject({
  /** `<project>/<plan>`; `<project>/plan.yaml` is the project's plan file */
  plan: z.string(),
  product: z.string(),
  status: z.enum(['later', 'active', 'paused', 'shelved', 'closed']),
  /**
   * `later`: parked (later, paused or shelved). `over`: active, no open row, at least one closed. Null: it is building,
   * proving or waiting (`read plan-roadmap` says which), has no row yet, or is closed
   */
  state: z.enum(['later', 'over']).nullable(),
  /** 1 is first; null: unranked */
  rank: z.number().int().positive().nullable(),
  /** this plan's days of supply at its product's shipped rate */
  days,
  supply: count,
  ready: count,
  /** its Issues that are neither ready nor running, by the class of their root (`read ready`); `held` is counted apart */
  blocked: z.strictObject({ work: count, gate: count, owner: count, stranded: count }),
  held: count,
  criticalPathDays: days,
  /** the lead dollars of its Issues against `appetite.usd`; null without an appetite. Reported only. */
  appetite: z
    .strictObject({
      usd: z.number().min(0),
      /** null: the usage store was not read */
      usedUsd: z.number().min(0).nullable(),
      share: z.number().min(0).nullable(),
    })
    .nullable(),
})
export type PlanListEntry = z.infer<typeof PlanListEntry>

export const PlanListQuery = z.object({ product: z.string().min(1).max(200).optional() })

export const PlanListModel = z
  .strictObject({
    at: z.string().describe('an ISO timestamp'),
    queueRead: z.boolean(),
    plans: z.array(PlanListEntry),
  })
  .meta({ id: 'PlanListModel' })
export type PlanListModel = z.infer<typeof PlanListModel>

const share = z.number().min(0).nullable()

/** Each row of a plan in exactly one class, so the classes sum to `total`. */
export const PlanStatsRows = z.strictObject({
  total: count,
  /** no Issue yet */
  planned: count,
  /** filed, ready to start */
  filed: count,
  running: count,
  /** by the root class of its wait (`read ready`) */
  blocked: z.strictObject({ work: count, gate: count, owner: count, stranded: count }),
  held: count,
  shipped: count,
  dropped: count,
  cancelled: count,
})
export type PlanStatsRows = z.infer<typeof PlanStatsRows>

export const PlanStatsModel = z
  .strictObject({
    at: z.iso.datetime(),
    queueRead: z.boolean(),
    name: z.string(),
    scope: z.enum(['plan', 'product']),
    plans: z.array(z.string()),
    /** the window of the figures over closed and landed work; null: all time */
    days: z.number().int().nullable(),
    rows: PlanStatsRows,
    /** `follows` edges onto the shipped rows' Issues; not the hand filings of `read follow-ups` */
    followUpsByEdge: z.strictObject({ followUps: count, shippedRows: count, perShippedRow: share }),
    fixFollow72h: z.strictObject({ due: count, followed: count, share }),
    firstVerification: z.strictObject({ watched: count, passed: count, share }),
    /** what the leads of the plans' Issues cost; null: the usage figures were not read */
    leadUsd: z.number().min(0).nullable(),
    medianFiledToClosedHours: z.number().min(0).nullable(),
    criticalPathDays: z.number().min(0),
    horizonDays: z.number().min(0),
    /** the dollars of the plans that state an `appetite.usd` against it */
    appetite: z.strictObject({ usd: z.number().min(0), usedUsd: z.number().min(0).nullable(), share }).nullable(),
  })
  .meta({ id: 'PlanStatsModel' })
export type PlanStatsModel = z.infer<typeof PlanStatsModel>
