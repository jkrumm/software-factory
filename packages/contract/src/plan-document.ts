import * as z from 'zod'

/** How a document found its plan (`domains/checkpoints/plan-of.ts`). */
export const PLAN_DOCUMENT_HOWS = ['stated', 'issue', 'named', 'session', 'title'] as const

/** One document of a plan: a Concept, Spec or Report that belongs to it. */
export const PlanDocument = z.strictObject({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['concept', 'spec', 'report']),
  at: z.string().describe('an ISO timestamp'),
  how: z.enum(PLAN_DOCUMENT_HOWS),
})
export type PlanDocument = z.infer<typeof PlanDocument>
