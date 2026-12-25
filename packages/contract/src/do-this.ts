import * as z from 'zod'
import { ERRAND_CARD_STEPS } from './checkpoints.ts'

/**
 * "Do this": what the owner does about one item of Needs you, built on the server so the Console never composes a command
 * from words. Each step is one line; `command` is what a copy button puts on the clipboard.
 */

/** Where his hands are for it: a machine, a device, a web portal, the Console's own buttons, or any terminal. */
export const DO_MACHINES = ['console', 'mini', 'macbook', 'iphone', 'portal', 'anywhere'] as const
export type DoMachine = (typeof DO_MACHINES)[number]

export const DoThis = z
  .strictObject({
    /** the lines, each one act: up to three, or an Errand card's steps with the line that marks them and the closing one */
    steps: z
      .array(z.string())
      .min(1)
      .max(ERRAND_CARD_STEPS + 2),
    /** where to do it; null for an item that is only to read */
    machine: z.enum(DO_MACHINES).nullable(),
    /** the machine in words, for the line over the steps (what a work-repo item hides says so) */
    where: z.string(),
    /** the command to copy, whole; null where the Console's own button does it, or nothing is to be run */
    command: z.string().nullable(),
    /** when the item ends by itself and what then happens (the default date); null when only his act ends it */
    ends: z.string().nullable(),
  })
  .meta({ id: 'DoThis' })
export type DoThis = z.infer<typeof DoThis>
