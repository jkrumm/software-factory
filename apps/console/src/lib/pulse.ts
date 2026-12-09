import type { PulseModel } from '@software-factory/contract'

const PACE = { above: 'Above recent pace', under: 'Under recent pace', level: 'At recent pace' } as const

/** The pace in a few words: "Under recent pace", or how long nothing has shipped. */
export function paceWord(flow: PulseModel['flow']): string {
  if (flow.pace !== 'idle') return PACE[flow.pace]
  return flow.hoursSinceShip === null ? 'Nothing shipped in 7 d' : `Nothing shipped for ${flow.hoursSinceShip} h`
}
