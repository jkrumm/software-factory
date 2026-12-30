import * as z from 'zod'
import { isStorable } from './storable.ts'

/** `factory host drain <host>`: empties a machine of leads and steps. */
export const HostDrainBody = z
  .object({
    reason: z.string().trim().min(1).max(500),
    wait: z.number().int().min(0).max(1440).optional().meta({
      description: 'minutes after which a turn still running is interrupted, saved and moved; without it none is',
    }),
  })
  .refine(isStorable, 'a NUL or a lone surrogate cannot be stored')
  .meta({ id: 'HostDrainBody' })
export type HostDrainBody = z.infer<typeof HostDrainBody>

export const HostDrainAnswer = z
  .object({
    host: z.string(),
    reason: z.string(),
    since: z.iso.datetime(),
    /** from then a turn still running is interrupted; null: none is */
    interruptAt: z.iso.datetime().nullable(),
    /** the Issues whose lead runs there now and moves at its turn end */
    leads: z.array(z.string()),
  })
  .meta({ id: 'HostDrainAnswer' })
export type HostDrainAnswer = z.infer<typeof HostDrainAnswer>

/** `drained: false`: it was not drained, so nothing changed. */
export const HostReturnAnswer = z.object({ host: z.string(), drained: z.boolean() }).meta({ id: 'HostReturnAnswer' })
export type HostReturnAnswer = z.infer<typeof HostReturnAnswer>
