import type { LeadSeat } from '@software-factory/contract'

const TIER_LETTER: Record<LeadSeat['tier'], string> = {
  open: 'OM',
  'open-light': 'OMl',
  'open-lead': 'OMd',
  'open-strong': 'OMs',
  haiku: 'H',
  sonnet: 'S',
  opus: 'O',
}
const EFFORT_LETTER: Record<LeadSeat['effort'], string> = { low: 'L', medium: 'M', high: 'H', xhigh: 'X', max: 'XX' }

/** A seat in letters: the tier (OM open model, with l, d, s for its light, lead and strong rows; H, S, O) and the effort (L, M, H, X, XX for max): `SH` is Sonnet at high effort. */
export const seatCode = ({ tier, effort }: Pick<LeadSeat, 'tier' | 'effort'>): string =>
  `${TIER_LETTER[tier]}${EFFORT_LETTER[effort]}`
