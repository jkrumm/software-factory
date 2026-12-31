import {
  AT_WORK_STATIONS,
  type AtWork,
  type AtWorkAgent,
  type AtWorkStation,
  type FlowListKey,
  type FlowMapModel,
  type FlowSourceKey,
  type NowModel,
  NOW_WORDS,
  type SeenCounts,
} from '@software-factory/contract'
import { longestFirst, STATION_NAMES } from './at-work.ts'
import { numberOf } from './flow.ts'
import { format } from './format.ts'
import { type StandingCard, standingOf } from './flow-room.ts'
import { type Stay, stayOf, usualWords } from './stay.ts'
import { timeWords } from './sealed.ts'

// The picture of Flow (`docs/design/flow.md`) as pure functions over `GET /v1/flow-map` (what came in, the usual times, what
// came back, the standing agents, the last moves), `GET /v1/at-work` (where each agent stands), `GET /v1/now` (the queue and
// what shipped, the same figures as the Overview's) and `GET /v1/shipped` (who can see what shipped).

const n = (value: number): string => format.number(value)

/** A station of the band: the agents' stations, and proving behind them. */
export type FlowStation = AtWorkStation | 'proving'

const STATION_DOES: Record<FlowStation, string> = {
  building: 'An agent writes the change',
  checking: 'Its tests run',
  reviewing: 'A second agent reads it',
  landing: 'It joins the product',
  going_live: 'It is switched on and tried',
  unknown: 'The record does not say where',
  proving: 'Watched on the live product',
}

export interface Dot {
  issue: string
  number: number
  name: string
  product: string
  /** minutes at this station; null where nothing says since when */
  minutes: number | null
  stuck: boolean
  /** past what its station takes: what has not happened, and what its agent says; null: not so */
  long: { stay: Stay; say: string } | null
  /** proving: the end of the watch */
  until: string | null
  /** proving: the share of the watch that is over */
  share: number | null
  on: string | null
}

export interface Station {
  id: FlowStation
  name: string
  does: string
  /** the usual minutes of one visit; null: not known */
  usual: number | null
  /** the figure under its name, in words; null: not known */
  figure: string | null
  /** longest first */
  dots: Dot[]
}

export interface Source {
  id: FlowSourceKey
  name: string
  came: number
  became: number
}

export interface QueueGroup {
  id: string
  name: string
  count: number
  /** its squares are drawn as full outlines: it can start */
  ready: boolean
}

export interface Queue {
  /** null: not read */
  total: number | null
  groups: QueueGroup[]
  /** begun, then set aside: no part of the queue */
  aside: number
}

export type SeenKey = keyof SeenCounts

export interface Out {
  id: SeenKey | 'otherWork'
  name: string
  count: number
}

export interface Shipped {
  total: number | null
  /** who can see it; null: not read */
  outs: Out[] | null
}

export interface Back {
  faults: number
  again: number
  undone: number | null
  refused: number
}

export interface Move {
  key: string
  number: number
  name: string
  product: string
  time: string
  /** "Landing → Going live" */
  step: string
  why: string
  was: string
}

export interface FlowPicture {
  sources: Source[]
  queue: Queue
  stations: Station[]
  shipped: Shipped
  back: Back
  moves: Move[]
  standing: StandingCard[]
}

/** The order of `others` and `him` first: who can see it, the widest first. */
const OUT_NAMES: Record<Out['id'], string> = {
  others: 'others',
  him: 'you',
  library: 'a library',
  agents: 'agents',
  nobody: 'nobody',
  notSaid: 'nobody said',
  otherWork: 'other work',
}
const OUT_ORDER = ['others', 'him', 'library', 'agents', 'nobody', 'notSaid'] as const

/** "4 min", "2 h", "3 d". */
export function minutesWords(minutes: number): string {
  if (minutes < 1) return '<1 min'
  if (minutes < 90) return `${Math.round(minutes)} min`
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / (24 * 60))} d`
}

const stationName = (id: string): string =>
  id === 'live'
    ? 'Shipped'
    : id === 'aside'
      ? 'Set aside'
      : id === 'dropped'
        ? 'Dropped'
        : ((STATION_NAMES as Record<string, string>)[id] ?? id)

const minutesSince = (at: string | null, now: number): number | null =>
  at === null ? null : Math.max(0, (now - Date.parse(at)) / 60_000)

/** How far through its watch a change is; null where the watch has no end. */
const shareOfWatch = (since: string, until: string | null, now: number): number | null => {
  if (until === null) return null
  const length = Date.parse(until) - Date.parse(since)
  return length > 0 ? Math.min(1, Math.max(0, (now - Date.parse(since)) / length)) : null
}

/** The agents at work: a watched change in proving has none on it. */
export const agentsAtWork = (stations: Station[]): number =>
  stations.reduce((sum, station) => sum + (station.id === 'proving' ? 0 : station.dots.length), 0)

const longOf = (agent: AtWorkAgent, station: string, now: number): Dot['long'] => {
  const stay = (agent.long ?? agent.stuck) ? stayOf(agent, station, now) : null
  return stay && { stay, say: agent.say.words }
}

function stationsOf(map: FlowMapModel, work: AtWork, now: number): Station[] {
  const usualOf = (id: FlowStation) => map.stations.find((one) => one.station === id)?.usualMinutes ?? null
  const at = Map.groupBy(work.agents.toSorted(longestFirst), (agent) => agent.station)
  const agents = AT_WORK_STATIONS.flatMap((id): Station[] => {
    const own = at.get(id) ?? []
    if (id === 'unknown' && own.length === 0) return []
    const usual = usualOf(id)
    const stay = map.stations.find((one) => one.station === id)?.stayMinutes
    return [
      {
        id,
        name: STATION_NAMES[id],
        does: STATION_DOES[id],
        // the track's line stands where the words measure: at building at nine in ten, never at the median
        usual: id === 'building' ? (stay ?? null) : usual,
        figure: usualWords(id === 'building' ? (stay ?? null) : usual),
        dots: own.map((agent) => ({
          issue: agent.issue,
          number: numberOf(agent.issue),
          name: agent.short ?? agent.title,
          product: agent.product ?? 'Other',
          minutes: agent.hereMinutes ?? minutesSince(agent.since, now),
          stuck: agent.stuck,
          long: longOf(agent, STATION_NAMES[id], now),
          until: null,
          share: null,
          on: agent.on || null,
        })),
      },
    ]
  })
  const proving: Station = {
    id: 'proving',
    name: STATION_NAMES.proving,
    does: STATION_DOES.proving,
    usual: usualOf('proving'),
    figure: usualWords(usualOf('proving')),
    dots: work.proving
      .toSorted((a, b) => a.since.localeCompare(b.since))
      .map((change) => ({
        issue: change.issue,
        number: numberOf(change.issue),
        name: change.short ?? change.title,
        product: change.product ?? 'Other',
        minutes: minutesSince(change.since, now),
        stuck: false,
        long: null,
        until: change.until,
        share: shareOfWatch(change.since, change.until, now),
        on: null,
      })),
  }
  return [...agents, proving]
}

/** The queue by what ends the wait, in the Overview's counts: can start first, then the reasons the server names. */
function queueOf(now: NowModel, aside: number): Queue {
  const { queued, canStart } = now.counts
  if (queued === null || canStart === null) return { total: null, groups: [], aside }
  return {
    total: queued,
    groups: [
      { id: 'can', name: NOW_WORDS.canStart.word, count: canStart, ready: true },
      ...now.cannotYetReasons
        .filter((reason) => reason.count > 0)
        .map((reason) => ({
          id: reason.kind,
          name: reason.words,
          count: reason.count,
          ready: false,
        })),
    ],
    aside,
  }
}

function shippedOf(now: NowModel, seen: { counts: SeenCounts; otherWork: number } | null): Shipped {
  const total = now.counts.shipped24h
  if (!seen) return { total, outs: null }
  const outs: Out[] = OUT_ORDER.map((id) => ({ id, name: OUT_NAMES[id], count: seen.counts[id] }))
  if (seen.otherWork > 0) outs.push({ id: 'otherWork', name: OUT_NAMES.otherWork, count: seen.otherWork })
  return { total, outs: outs.filter((out) => out.count > 0) }
}

/** How long it was at the station it left; for a run of checks, how many there were and over what time. */
function wasWords({ checked, minutes }: FlowMapModel['moves'][number]): string {
  if (checked)
    return `${n(checked.count)} ${checked.count === 1 ? 'check' : 'checks'} in ${minutesWords(checked.minutes)}`
  return minutes === null ? '' : minutesWords(minutes)
}

function movesOf(map: FlowMapModel, now: number): Move[] {
  return map.moves
    .toReversed()
    .slice(0, 12)
    .map((move) => ({
      key: `${move.issue} ${move.at}`,
      number: numberOf(move.issue),
      name: move.name ?? `#${numberOf(move.issue)}`,
      product: move.product,
      time: timeWords(move.at, now),
      step: `${stationName(move.from)} → ${stationName(move.to)}`,
      why: move.why ?? '',
      was: wasWords(move),
    }))
}

export interface FlowInputs {
  map: FlowMapModel
  work: AtWork
  now: NowModel
  /** null: not read, and the fan of who sees it is left out */
  seen: { counts: SeenCounts; otherWork: number } | null
}

/** The whole picture from one reading of each answer. */
export function flowPicture({ map, work, now, seen }: FlowInputs, clock: number): FlowPicture {
  // ages count up to now, and never from before the answer
  const upTo = Math.max(clock, Date.parse(work.at))
  return {
    sources: map.sources.flatMap(({ source, name, came, became }) =>
      source === 'other' && came === 0 ? [] : [{ id: source, name, came, became }],
    ),
    queue: queueOf(now, work.aside.length),
    stations: stationsOf(map, work, upTo),
    shipped: shippedOf(now, seen),
    back: {
      faults: map.back.repairs,
      again: map.back.regressions,
      undone: map.back.rollbacks,
      refused: map.back.redLandings,
    },
    moves: movesOf(map, upTo),
    standing: standingOf(map, upTo),
  }
}

// -- the one scale ----------------------------------------------------------------------------------------------------------

/** The px of one change in every stream and ribbon: `band` holds the larger of what came in and what shipped. */
export function scaleOf({ sources, shipped }: FlowPicture, band: number): number {
  const came = sources.reduce((sum, source) => sum + source.came, 0)
  const out = (shipped.outs ?? []).reduce((sum, one) => sum + one.count, 0)
  return band / Math.max(1, came, out, shipped.total ?? 0)
}

// -- where a dot stands ----------------------------------------------------------------------------------------------------

/** The usual time stands at 40 % of a station; right of it each doubling takes the same step. */
export const USUAL = 0.4
export const STEP = 0.19
export function placeOf(minutes: number | null, usual: number | null): number {
  // nothing to compare with: the start, as for a stay with no time
  if (minutes === null || usual === null || usual <= 0) return 0
  const u = usual
  return minutes <= u ? (minutes / u) * USUAL : Math.min(0.98, USUAL + STEP * Math.log2(minutes / u))
}

export interface Placed extends Dot {
  /** px from the station's left edge and from the band's top */
  x: number
  y: number
}

/** Dots that never overlap: each takes the row nearest the middle that is free at its x, else moves right. */
export function swarm(station: Station, width: number, height: number, size: number): Placed[] {
  const r = size / 2
  const step = size + 2
  const mid = height / 2
  const put: Placed[] = []
  for (const dot of station.dots) {
    // a watched change stands by how much of its watch is over, any other by its time against the usual
    const at = dot.share ?? placeOf(dot.minutes, station.usual)
    const ax = 10 + at * (width - 20)
    let found: { x: number; y: number } | null = null
    // to the right of its place first, then to the left of it
    for (let n = 0; n < (width / step) * 4 && !found; n += 1) {
      const x = ax + (n % 2 === 0 ? 1 : -1) * Math.ceil(n / 2) * (step / 2)
      if (x > width - r || x < r) continue
      for (let k = 0; k * step <= mid - r && !found; k += 1) {
        const y = [mid - k * step, mid + k * step].find(
          (row) => !put.some((p) => Math.hypot(p.x - x, p.y - row) < step - 0.1),
        )
        if (y !== undefined) found = { x, y }
      }
    }
    put.push({ ...dot, ...(found ?? { x: ax, y: mid }) })
  }
  return put
}

/** The one that stands longest at a station is named under it, when it is far past the usual or few are at work. */
export function namedOf(station: Station, agents: number): Dot | null {
  const [worst] = station.dots
  if (!worst) return null
  if (worst.stuck || agents < 4) return worst
  return station.usual !== null && (worst.minutes ?? 0) > station.usual * 1.5 ? worst : null
}

export const dotWords = (station: Station, dot: Dot, now: number): string =>
  [
    dot.name,
    dot.product,
    ...(dot.long
      ? [dot.long.stay.words, station.figure, dot.long.say]
      : [
          dot.minutes === null ? station.name : `${station.name} for ${minutesWords(dot.minutes)}`,
          station.figure ?? 'no usual time yet',
        ]),
    dot.until === null ? null : `watched until ${timeWords(dot.until, now)}`,
    dot.on,
  ]
    .filter(Boolean)
    .join(' · ')

export const refusedWords = (refused: number): string =>
  `${n(refused)} ${refused === 1 ? 'landing' : 'landings'} refused, sent back`

/** The list each part of "came back" opens. */
export const BACK_LISTS = {
  faults: 'repairs',
  again: 'regressions',
  undone: 'rollbacks',
  refused: 'red_landings',
} as const satisfies Record<keyof Back, FlowListKey>
