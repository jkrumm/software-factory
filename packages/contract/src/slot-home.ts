import * as z from 'zod'
import { readUntil } from './until.ts'

/**
 * The switch that keeps test steps off the mini (`factory slot home`): a file in the deploy-lock directory, written
 * `off until <time>`. The CLI and the server read it at each call, and it ends by itself.
 */
export const SLOT_HOME_MARKER = 'slot-home.off'

/** What the marker file says at `now`: the end of the switch, null when it is off duty, or that its words are no marker. */
export function slotHomeOf(text: string, now: Date): { until: Date } | { unread: string } | null {
  const read = readUntil(text.trim())
  if (read?.value !== 'off') return { unread: `not "off until <time>": ${text.trim().slice(0, 80)}` }
  return read.until.getTime() > now.getTime() ? { until: read.until } : null
}

export const SlotHomeStep = z.object({ step: z.string(), why: z.string() })

/** `GET /slots/home`: whether test steps may run on the mini, and which ones still do. */
export const SlotHomeView = z.object({
  /** null: steps run on the mini as usual */
  off: z.object({ until: z.iso.datetime({ offset: true }) }).nullable(),
  /** the switch's file could not be read or understood */
  unread: z.string().optional(),
  /** declared steps that run on the mini whatever the switch says, each with its reason */
  stays: z.array(SlotHomeStep),
  /** steps that ran on the mini since the switch was set, with why; empty while it is not set */
  ran: z.array(SlotHomeStep.extend({ runs: z.number().int() })),
})
export type SlotHomeView = z.infer<typeof SlotHomeView>
