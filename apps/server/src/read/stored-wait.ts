import * as z from 'zod'

/** The stored wait of a waiting Issue, as far as the reads need it. */
export const StoredWait = z.looseObject({
  until: z.string().optional(),
  after: z.array(z.string()).optional(),
  gates: z.array(z.string()).optional(),
  holds: z.looseObject({ id: z.string().optional() }).optional(),
})
export type StoredWait = z.infer<typeof StoredWait>
