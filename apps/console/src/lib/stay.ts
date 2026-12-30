import type { AtWorkAgent } from '@software-factory/contract'
import { ageShort } from './age.ts'

// The words of a stay longer than usual, one for the Overview, Flow and a change's panel.

const span = (minutes: number): string => (minutes < 1 ? '<1 min' : ageShort(minutes * 60_000))

/** One form and one rounding for a station's usual, wherever it is said. */
export const usualWords = (usual: number | null): string | null => (usual === null ? null : `usually ${span(usual)}`)

type Stayed = Pick<AtWorkAgent, 'station' | 'hereMinutes' | 'usualMinutes' | 'stayMinutes' | 'stuck' | 'heardAt'>

/**
 * What a station's figure says. Building names what nine in ten stay under: its median is cut by every check and review,
 * and reads as the time a change takes to build. Elsewhere one stay is one visit, so the usual is true.
 */
export function figureWords(station: string, usual: number | null, stay: number | null | undefined): string | null {
  if (station === 'building') return stay == null ? null : `9 in 10 stay under ${span(stay)}`
  return usualWords(usual)
}

export interface Stay {
  /** what has not happened and for how long; at another station, the time against the usual there */
  words: string
  /** true where `words` already says the stay is long, so a mark beside it needs no word of its own */
  saysLong: boolean
  figure: string | null
  /** both as one sentence */
  line: string
}

/** `station` is the station's name on screen; null where nothing says how long it has stood there. */
export function stayOf(agent: Stayed, station: string, now: number): Stay | null {
  const { hereMinutes: here } = agent
  if (here === null) return null
  const figure = figureWords(agent.station, agent.usualMinutes, agent.stayMinutes)
  const joined = (words: string, saysLong: boolean): Stay => ({
    words,
    saysLong,
    figure,
    line: figure === null ? words : `${words}, ${figure}`,
  })
  if (agent.station !== 'building' || agent.stayMinutes == null)
    return joined(`Long at ${station}: ${span(here)}`, true)
  const silent =
    agent.stuck && agent.heardAt
      ? `, nothing from its agent for ${span((now - Date.parse(agent.heardAt)) / 60_000)}`
      : ''
  return joined(`No check for ${span(here)}${silent}`, false)
}
