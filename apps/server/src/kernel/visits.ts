import type { AtWorkStation, SpanKind } from '@software-factory/contract'
import { rangesOf, SPLIT_ORDER, type SplitSpan, subtract, union, type Range } from './split.ts'

/** The station a span of each kind is at; the one table. */
export const STATION_OF: Partial<Record<SpanKind, AtWorkStation>> = {
  owner: 'building',
  agent: 'building',
  check: 'checking',
  slot_wait: 'checking',
  review: 'reviewing',
  ci: 'landing',
  merge_line: 'landing',
  merge_window: 'landing',
}

/** A recorded wait ends a visit: the change left the station, and arrives anew after it. */
const BREAKS: ReadonlySet<SpanKind> = new Set(['wait_start', 'external', 'owner'])

/** The kinds that are work; the rest of a visit (a queue for a slot or the line, a person, a gap) is waiting. */
const WORKED: ReadonlySet<SpanKind> = new Set(['agent', 'check', 'review', 'ci', 'merge_window'])

export interface Visit {
  station: AtWorkStation
  from: number
  to: number
  /** seconds of the visit that were work; the rest of `to - from` was waiting */
  worked: number
}

/**
 * A change's visits to the stations, from its spans made exclusive (`SPLIT_ORDER`): the minutes of one station that no other
 * station and no recorded wait break are one visit, unrecorded gaps included. The one reading of "time at a station": since
 * it last arrived there, and what a usual visit takes.
 */
export function visitsOf(spans: readonly SplitSpan[], now: Date): Visit[] {
  const pieces: { kind: SpanKind; range: Range }[] = []
  let taken: Range[] = []
  for (const kind of SPLIT_ORDER) {
    const own = subtract(rangesOf(spans, [kind], now), taken)
    taken = union([...taken, ...own])
    if (BREAKS.has(kind) || STATION_OF[kind]) for (const range of own) pieces.push({ kind, range })
  }
  const visits: Visit[] = []
  let left = false
  for (const { kind, range } of pieces.toSorted((a, b) => a.range[0] - b.range[0])) {
    const station = BREAKS.has(kind) ? undefined : STATION_OF[kind]
    if (!station) {
      left = true
      continue
    }
    const worked = WORKED.has(kind) ? (range[1] - range[0]) / 1000 : 0
    const last = visits.at(-1)
    if (!left && last?.station === station) {
      last.to = range[1]
      last.worked += worked
    } else visits.push({ station, from: range[0], to: range[1], worked })
    left = false
  }
  return visits
}

/** The seconds of each finished visit, by station: what a station's usual is read from. */
export function visitSeconds(spans: readonly SplitSpan[], now: Date): Partial<Record<AtWorkStation, number[]>> {
  const seconds: Partial<Record<AtWorkStation, number[]>> = {}
  for (const { station, from, to } of visitsOf(spans, now)) {
    ;(seconds[station] ??= []).push(Math.round((to - from) / 1000))
  }
  return seconds
}
