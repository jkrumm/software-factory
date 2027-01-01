import * as z from 'zod'

/**
 * One question for the owner: the same record in the chat that ordered the work, in Yours and on the change. An
 * answer to an agent's Decision is `POST /v1/decisions/:id/answer`, which goes straight to the agent that asked; one to
 * an owner gate is `factory gate answer`.
 */
export const Question = z
  .strictObject({
    /** the Decision's id, or `gate_<n>` for an owner gate */
    id: z.string(),
    /** the change whose agent asks */
    issue: z.string(),
    /** its short name */
    change: z.string(),
    /** its plan, `<project>/<plan>`; null for a single change */
    plan: z.string().nullable(),
    /** the one matter asked */
    matter: z.string(),
    /** what a tap sends (`answer`) and what it leads to; his own words are an answer too */
    answers: z.array(z.strictObject({ answer: z.string(), means: z.string() })),
    /** the index of the answer the agent proposes; null when its proposal is none of them */
    proposed: z.number().int().min(0).nullable(),
    /** what happens without an answer */
    otherwise: z.string(),
    /** the answer taken without one, and when; both null when nothing is taken */
    defaultAnswer: z.string().nullable(),
    defaultAt: z.string().nullable(),
    askedAt: z.string(),
  })
  .meta({ id: 'Question' })
export type Question = z.infer<typeof Question>
