import { MACBOOK, type MiniCause, OWNER_WORDS } from '@software-factory/contract'
import tokens from '../basalt.tokens.ts'

/** The words for what kept work on the mini, in the reader's words. */
export const CAUSE_WORDS: Record<MiniCause, string> = {
  needs_mini: 'Needs something only the mini has',
  not_recognised: 'Command not recognised',
  not_admitted: 'Project not set up for other machines',
  no_room_or_away: 'Others were full or away',
  held_after_red: 'Kept here after a red run',
  waited_for_host: 'Waited for another machine first',
  quick_lane: 'Too short to send away',
  mini_free: 'The mini had room',
  other: 'Other reasons',
}

/** By the word on screen; s4 is left out, as amber means stuck. */
const SLOTS = new Map([
  [OWNER_WORDS.mini, 's1'],
  [OWNER_WORDS.vps, 's2'],
  [MACBOOK, 's3'],
  [OWNER_WORDS.instabox, 's5'],
] as const)

/** The colour slot of a machine: its own wherever it is drawn and whoever is missing. One no rule knows takes s7. */
export const machineSlot = (word: string) => SLOTS.get(word) ?? 's7'
export const machineColor = (word: string) => tokens.series.console[machineSlot(word)]
