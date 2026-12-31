import type { MiniCause } from '@software-factory/contract'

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
