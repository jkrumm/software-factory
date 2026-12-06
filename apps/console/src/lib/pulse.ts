import type { PulseModel } from '@software-factory/contract'

export interface FlowWords {
  /** the header's line from 840 px up */
  line: string
  /** the phone's line: the pace alone */
  short: string
  /** the hover and the accessible name: the line and the rise behind it */
  full: string
}

const RISE = { tests: 'test waits rising', load: 'load rising' } as const

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

const PACE = { above: 'Above recent pace', under: 'Under recent pace', level: 'At recent pace' } as const

/** The pace in a few words: "Under recent pace", or how long nothing has shipped. */
export function paceWord(flow: PulseModel['flow']): string {
  if (flow.pace !== 'idle') return PACE[flow.pace]
  return flow.hoursSinceShip === null ? 'Nothing shipped in 7 d' : `Nothing shipped for ${flow.hoursSinceShip} h`
}

/** The flow line of the header: the server's own sentence; a stale reading says so and stops describing. */
export function flowWords(pulse: PulseModel, clock: (at: string) => string): FlowWords {
  if (pulse.stale) {
    const line = pulse.readingAt ? `Stale: the last reading is from ${clock(pulse.readingAt)}` : 'Stale: no reading yet'
    return { line, short: 'Stale reading', full: line }
  }
  const { flow } = pulse
  const rise = flow.trend ? RISE[flow.trend.reason] : null
  const line = capital(rise ? `${flow.line} · ${rise}` : flow.line)
  return {
    line,
    short: paceWord(flow),
    full: capital(flow.trend ? `${flow.line}. ${capital(flow.trend.words)}` : flow.line),
  }
}
