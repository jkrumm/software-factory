import * as z from 'zod'
import { Measurement } from './measurement.ts'
import { FixPair } from './read-models.ts'

/** The fixed rules that find what is worth an act (`domains/improve/worth.ts`); one insight is open per rule and product. */
export const INSIGHT_RULES = [
  'not-live',
  'paused-changing',
  'decision-due',
  'need-again',
  'redone',
  'finder-noise',
  'chat-refused',
  'call-refused',
  'slow-answer',
] as const
export type InsightRule = (typeof INSIGHT_RULES)[number]

/** The days the `redone` rule counts over, and of the changes listed on its insight. */
export const REDONE_DAYS = 30

/** How an insight ended. */
export const INSIGHT_ENDS = ['no longer true', 'acted', 'not useful'] as const
export type InsightEnd = (typeof INSIGHT_ENDS)[number]

export const Insight = z
  .strictObject({
    id: z.number().int().min(1),
    rule: z.enum(INSIGHT_RULES),
    product: z.string(),
    claim: z.string(),
    /** one figure; a higher value is worse, whatever the rule */
    figure: z.strictObject({ value: z.number(), unit: z.string() }),
    window: z.string(),
    counted: z.string(),
    couldBeWrong: z.string(),
    /** the act as a sentence in the owner's words; no rule acts by itself */
    act: z.string(),
    /** when the figure is read next, YYYY-MM-DD */
    nextReading: z.string(),
    /** what the factory did already; null: nothing */
    done: z.string().nullable(),
    foundAt: z.string(),
    lastTrueAt: z.string(),
    /** `redone` only: the changes done twice of its product, read over `REDONE_DAYS` with the insight */
    pairs: z.array(FixPair).optional(),
  })
  .meta({ id: 'Insight' })
export type Insight = z.infer<typeof Insight>

export const InsightsModel = z
  .strictObject({ at: z.string(), insights: z.array(Insight) })
  .meta({ id: 'InsightsModel' })
export type InsightsModel = z.infer<typeof InsightsModel>

export const InsightReply = z
  .strictObject({ id: z.number().int().min(1), ended: z.enum(INSIGHT_ENDS) })
  .meta({ id: 'InsightReply' })
export type InsightReply = z.infer<typeof InsightReply>

export const InsightUsefulReply = z.object({ id: z.number().int().min(1) }).meta({ id: 'InsightUsefulReply' })
export type InsightUsefulReply = z.infer<typeof InsightUsefulReply>

/** `read`: figures are stored; `due`: none yet; `never_read`: 14 days past its date; `waiting`: no date yet. */
export const DECISION_READINGS = ['read', 'due', 'never_read', 'waiting'] as const
export type DecisionReading = (typeof DECISION_READINGS)[number]

/** A figure is read this many days past its date before it counts as never read. */
export const DECISION_OVERDUE_DAYS = 14

export const DecisionMeasure = z.strictObject({
  row: z.string(),
  title: z.string(),
  short: z.string(),
  issue: z.string().nullable(),
  state: z.enum(DECISION_READINGS),
  /** the day the figure is due, YYYY-MM-DD; null: nothing sets it yet */
  due: z.string().nullable(),
  figures: z.array(Measurement),
})
export type DecisionMeasure = z.infer<typeof DecisionMeasure>

export const DecisionPlan = z.strictObject({
  plan: z.string(),
  title: z.string(),
  product: z.string(),
  /** the newest dated decision; null: the plan's own, no words of the owner */
  date: z.string().nullable(),
  /** the owner's words as written in the plan; empty: "this plan's" */
  decided: z.array(z.strictObject({ date: z.string(), words: z.string() })),
  measures: z.array(DecisionMeasure),
})
export type DecisionPlan = z.infer<typeof DecisionPlan>

export const DecisionResultsModel = z
  .strictObject({
    at: z.string(),
    days: z.number().int(),
    plans: z.array(DecisionPlan),
    /** plans with a decision and no measurement row: no figure was named */
    noFigureNamed: z.strictObject({ count: z.number().int(), plans: z.array(z.string()) }),
  })
  .meta({ id: 'DecisionResultsModel' })
export type DecisionResultsModel = z.infer<typeof DecisionResultsModel>

export const DECISION_RESULTS_DAYS = 90

export const DecisionResultsQuery = z.object({
  days: z
    .string()
    .regex(/^[0-9]{1,3}$/, 'a whole number of days, 1 to 365')
    .refine((text) => Number(text) >= 1 && Number(text) <= 365, 'a whole number of days, 1 to 365')
    .optional(),
})
export type DecisionResultsQuery = z.infer<typeof DecisionResultsQuery>
