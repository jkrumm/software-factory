import * as z from 'zod'

/** The chat that ordered something, and his message it followed, word for word. */
export const OrderedBy = z
  .object({
    thread: z.number().int(),
    title: z.string(),
    /** the message of his the order followed; null: the agent's own idea */
    message: z.object({ n: z.number().int(), text: z.string(), at: z.string() }).nullable(),
  })
  .meta({ id: 'OrderedBy' })
export type OrderedBy = z.infer<typeof OrderedBy>
