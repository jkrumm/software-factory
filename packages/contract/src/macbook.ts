import * as z from 'zod'

// The MacBook's runner mode as the Machines room reads and switches it (`GET`/`POST /v1/machines/macbook/mode`).

export const MACBOOK_MODES = ['on', 'auto', 'off'] as const
export const MacbookMode = z.enum(MACBOOK_MODES)
export type MacbookMode = z.infer<typeof MacbookMode>

export const MacbookModeBody = z.strictObject({ mode: MacbookMode })
export type MacbookModeBody = z.infer<typeof MacbookModeBody>

/** What `runner-mode status` says now; `reachable` false: it did not answer, and everything but `since` is empty. */
export const MacbookModeModel = z
  .strictObject({
    at: z.iso.datetime(),
    reachable: z.boolean(),
    mode: MacbookMode.nullable(),
    state: z.enum(['serving', 'blocked', 'off']).nullable(),
    /** step places it offers now */
    offered: z.number().int().nullable(),
    /** the status's words for why it serves nothing or less */
    reasons: z.array(z.string()),
    /** the last time it answered the factory's probe, where it does not answer now */
    since: z.iso.datetime().nullable(),
    /** false: the switch found the mode it was asked for already */
    changed: z.boolean(),
  })
  .meta({ id: 'MacbookModeModel' })
export type MacbookModeModel = z.infer<typeof MacbookModeModel>
