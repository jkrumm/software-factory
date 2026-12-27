import {
  AT_WORK_STATIONS,
  type AtWork,
  type AtWorkStation,
  FLOW_SOURCES,
  type FlowListKey,
  type FlowListModel,
  type FlowMapModel,
  type FlowSourceKey,
} from '@software-factory/contract'
import { longestFirst, type Square, squareOf, STATION_NAMES } from './at-work.ts'
import { numberOf } from './flow.ts'
import { format } from './format.ts'
import { timeWords } from './sealed.ts'

// The Flow room (`docs/design/flow.md`) as pure functions over `GET /v1/flow-map` (what came in, the queue, what shipped, what
// came back, the standing agents) and `GET /v1/at-work` (where each agent stands). Nothing here fetches or draws.

const n = (value: number): string => format.number(value)

/** What each source is, for someone who sees the factory for the first time. */
const SOURCE_WORDS: Record<FlowSourceKey, string> = {
  chats: 'What you ask for',
  plans: 'Bigger work, cut into changes',
  alerts: 'A check or a server reports a fault',
  upkeep: 'Look for what grew old or slow',
  marks: 'A spot you mark on a page',
  agents: 'What one finds on its way',
  other: 'From nowhere the record names',
}

const STATION_WORDS: Record<AtWorkStation, string> = {
  building: 'An agent writes the change',
  checking: 'Its tests run',
  reviewing: 'A second agent reads it',
  landing: 'It joins the product',
  going_live: 'It is switched on and tried',
  unknown: 'The record does not say where',
}

export interface SourceBox {
  id: FlowSourceKey
  name: string
  does: string
  count: number
  words: string
}

export interface StationBox {
  id: AtWorkStation
  name: string
  does: string
  count: number
  squares: Square[]
  /** the picture outlines it */
  jam: boolean
}

/** The small squares of the queue: past `QUEUE_SQUARES` one stands for several. */
export interface QueueBox {
  /** null: the queue was not read */
  count: string | null
  canStart: string | null
  cannotYet: string | null
  /** started, then set aside: they wait for a time, an answer or another change */
  aside: number
  ready: number
  later: number
  each: number
}

export interface BackLine {
  id: FlowListKey
  count: string
  words: string
}

/** Where a standing agent acts: at the sources, at the queue, at one station, once it is live, or on nothing the map draws. */
export type Region = 'sources' | 'queue' | AtWorkStation | 'live' | 'all'

export interface StandingCard {
  id: string
  name: string
  does: string
  /** the source it acts on, beside its state; null where the panel's title says the place */
  at: string | null
  state: 'awake' | 'asleep' | 'paused' | 'off'
  stateWords: string
  /** why it is paused and until when */
  reason: string | null
  line: string | null
  /** a team member: its charter opens with what it does */
  chartered: boolean
}

export interface StandingPanel {
  region: Region
  title: string
  cards: StandingCard[]
}

export interface Jam {
  station: AtWorkStation
  count: string
  /** "changes stand at landing, the oldest for 31 minutes, usually 8 minutes" */
  words: string
}

export interface FlowPicture {
  head: { jam: Jam | null; words: string }
  cameIn: string
  /** some of it led to no work */
  dropped: boolean
  sources: SourceBox[]
  queue: QueueBox
  stations: StationBox[]
  live: { count: string; shipped: number; squares: Square[]; proving: number }
  back: BackLine[]
  standing: StandingPanel[]
}

/** More small squares than this in the queue, and one stands for several. */
const QUEUE_SQUARES = 150
/** The newest changes to go live that are drawn. */
const LIVE_SQUARES = 40

const HOUR = 60
/** "31 minutes", "3 hours". */
function minutesWords(minutes: number): string {
  if (minutes < 1) return 'under a minute'
  const hours = minutes >= 2 * HOUR
  const value = hours ? Math.floor(minutes / HOUR) : Math.round(minutes)
  return `${n(value)} ${hours ? 'hour' : 'minute'}${value === 1 ? '' : 's'}`
}

function jamOf(map: FlowMapModel, work: AtWork, now: number): Jam | null {
  const station = AT_WORK_STATIONS.find((id) => id === map.jam)
  if (!station) return null
  const stand = work.agents.filter((agent) => agent.station === station)
  const usual = map.stations.find((one) => one.station === station)?.usualMinutes ?? null
  const since = stand.toSorted(longestFirst)[0]?.since ?? null
  // the two answers are read apart: a jam that is over by the newer one is none
  if (since === null || usual === null) return null
  const longest = Math.max(now, Date.parse(work.at)) - Date.parse(since)
  const minutes = longest / 60_000
  if (minutes <= usual) return null
  const one = stand.length === 1
  const at = STATION_NAMES[station].toLowerCase()
  const usually = minutesWords(usual)
  return {
    station,
    count: n(stand.length),
    words: one
      ? `change stands at ${at}, for ${minutesWords(minutes)}, usually ${usually}`
      : `changes stand at ${at}, the oldest for ${minutesWords(minutes)}, usually ${usually}`,
  }
}

function queueOf(map: FlowMapModel, aside: number): QueueBox {
  const count = (id: 'can_start' | 'cannot_yet') => map.stations.find((one) => one.station === id)?.count ?? null
  const [can, cannot] = [count('can_start'), count('cannot_yet')]
  if (can === null || cannot === null)
    return { count: null, canStart: null, cannotYet: null, aside, ready: 0, later: 0, each: 1 }
  const each = Math.max(1, Math.ceil((can + cannot) / QUEUE_SQUARES))
  return {
    count: n(can + cannot),
    canStart: n(can),
    cannotYet: n(cannot),
    aside,
    ready: Math.ceil(can / each),
    later: Math.ceil(cannot / each),
    each,
  }
}

/** The changes in their watch, and those the record says went live lately: the same square that stood at a station. */
function liveSquares(map: FlowMapModel, work: AtWork, now: number): Square[] {
  const square = (issue: string, words: string): Square => ({
    issue,
    number: numberOf(issue),
    agent: null,
    words,
    tone: 'live',
  })
  const watched = work.proving.map((change) =>
    square(change.issue, `${change.title} · live since ${timeWords(change.since, now)}, still watched`),
  )
  const busy = new Set([...work.agents, ...work.proving, ...work.aside].map((change) => change.issue))
  const live = new Map(map.moves.filter((move) => move.to === 'live').map((move) => [move.issue, move]))
  const done = [...live.values()]
    .filter((move) => !busy.has(move.issue))
    .toReversed()
    .map((move) => square(move.issue, `${move.product} · proven ${timeWords(move.at, now)}`))
  return [...watched, ...done].slice(0, LIVE_SQUARES)
}

const isOne = <T extends string>(all: readonly T[], value: string | null): value is T =>
  value !== null && (all as readonly string[]).includes(value)

function regionOf(actsOn: string | null): Region {
  if (isOne(FLOW_SOURCES, actsOn)) return 'sources'
  if (actsOn === 'can_start' || actsOn === 'cannot_yet') return 'queue'
  if (isOne(AT_WORK_STATIONS, actsOn)) return actsOn
  return actsOn === 'live' || actsOn === 'proving' ? 'live' : 'all'
}

const REGIONS: readonly Region[] = ['sources', 'queue', ...AT_WORK_STATIONS, 'live', 'all']

const regionTitle = (region: Region): string => {
  if (region === 'sources') return 'Standing agents where work comes in'
  if (region === 'queue') return 'At the queue'
  if (region === 'live') return 'Once it is live'
  return region === 'all' ? 'On all of it' : `At ${STATION_NAMES[region].toLowerCase()}`
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/** The charter's closing line is "Name - figure - details": the card has the name, and the sheet the details. */
function lineOf(name: string, text: string | null): string | null {
  if (text === null) return null
  const parts = text.split(' - ')
  const own = parts.length > 1 && parts[0]?.trim().toLowerCase() === name.toLowerCase()
  return sentence((own ? parts[1] : text) ?? text)
}

type Standing = FlowMapModel['standing'][number]

function cardOf(agent: Standing, sources: ReadonlyMap<string, string>, now: number): StandingCard {
  const last = agent.lastLine === null ? null : timeWords(agent.lastLine.at, now)
  const words = {
    awake: 'Awake',
    asleep: last === null ? 'Asleep, no shift yet' : `Asleep, last ${last}`,
    paused: 'On pause',
    off: 'Off',
  } as const
  const reason = agent.reason ?? 'no reason is on record'
  const why = {
    paused: /\buntil\b/.test(reason) ? reason : `${reason}, until someone resumes it`,
    off: reason,
    awake: null,
    // a waking member's own words say nothing his eye needs; a loop's say that it failed
    asleep: agent.kind === 'loop' ? agent.reason : null,
  }[agent.state]
  return {
    id: agent.id,
    name: agent.name,
    does: agent.does,
    at: (agent.actsOn && sources.get(agent.actsOn)) || null,
    state: agent.state,
    stateWords: words[agent.state],
    reason: why === null ? null : sentence(why),
    line: lineOf(agent.name, agent.lastLine?.text ?? null),
    chartered: agent.kind === 'member',
  }
}

function standingOf(map: FlowMapModel, now: number): StandingPanel[] {
  const sources = new Map<string, string>(map.sources.map((source) => [source.source, source.name]))
  const by = Map.groupBy(map.standing, (agent) => regionOf(agent.actsOn))
  return REGIONS.flatMap((region) => {
    const agents = by.get(region)
    if (!agents) return []
    return [{ region, title: regionTitle(region), cards: agents.map((agent) => cardOf(agent, sources, now)) }]
  })
}

function backOf({ redLandings, regressions, rollbacks, repairs }: FlowMapModel['back']): BackLine[] {
  const line = (id: FlowListKey, count: number | null, one: string, many: string): BackLine => ({
    id,
    count: count === null ? '–' : n(count),
    words: count === null ? `${many}: not read` : count === 1 ? one : many,
  })
  return [
    line('repairs', repairs, 'fault filed as new work', 'faults filed as new work'),
    line('regressions', regressions, 'change broke again once live', 'changes broke again once live'),
    line('rollbacks', rollbacks, 'deploy put back', 'deploys put back'),
    line('red_landings', redLandings, 'landing refused, back to its agent', 'landings refused, back to their agents'),
  ]
}

/** The whole picture from one reading of each answer. */
export function flowPicture(map: FlowMapModel, work: AtWork, acts: ReadonlySet<string>, clock: number): FlowPicture {
  const now = Math.max(clock, Date.parse(work.at))
  const jam = jamOf(map, work, now)
  const at = Map.groupBy(work.agents.toSorted(longestFirst), (agent) => agent.station)
  const shipped = map.stations.find((one) => one.station === 'live')?.count ?? 0
  return {
    head: { jam, words: work.agents.length === 0 ? 'Nothing is at work' : 'Everything moves' },
    cameIn: n(map.cameIn),
    dropped: map.sources.some((source) => source.without > 0),
    sources: map.sources.flatMap(({ source, name, came }) =>
      source === 'other' && came === 0
        ? []
        : [{ id: source, name, does: SOURCE_WORDS[source], count: came, words: came === 0 ? 'none' : n(came) }],
    ),
    queue: queueOf(map, work.aside.length),
    stations: AT_WORK_STATIONS.flatMap((id) => {
      const agents = at.get(id) ?? []
      if (id === 'unknown' && agents.length === 0) return []
      return [
        {
          id,
          name: STATION_NAMES[id],
          does: STATION_WORDS[id],
          count: agents.length,
          squares: agents.map((agent) => squareOf(agent, acts, now)),
          jam: jam?.station === id,
        },
      ]
    }),
    live: { count: n(shipped), shipped, squares: liveSquares(map, work, now), proving: work.proving.length },
    back: backOf(map.back),
    standing: standingOf(map, now),
  }
}

// -- where everything stands on the wide picture, in percent of its width ------------------------------------------------

/** The columns of the belt: sources, their streams, the queue, a stream, the stations, a stream, live. */
const WIDTHS = { sources: 20, streams: 5, queue: 14, stream: 2, stations: 48, live: 9 } as const
/** The rows of cards above the belt. */
const CARD_ROWS = 3

const percent = (value: number): string => `${Math.round(value * 100) / 100}%`

export interface Drawing {
  /** the grid of the belt and the grid of the panels above it */
  belt: string
  panels: string
  /** cards side by side in each panel */
  columns: number[]
  /** the lines from a panel to its place, as paths in a box of 100 by 100 */
  ties: { region: Region; path: string }[]
  /** each source's stream into the queue, as wide as its count, in a box of 100 by 100; null: nothing came */
  streams: { id: FlowSourceKey; path: string; none: boolean }[]
  /** how high the streams of what shipped are, in percent of the boxes */
  through: string
  /** where what came back leaves and arrives */
  back: { left: string; right: string }
}

/** The biggest stream fills this much of its source's row. */
const ROW_FILL = 0.9
/** All streams together take at most this much of the queue's side. */
const SIDE_FILL = 60

const curve = (y0: number, y1: number, high: number): string =>
  `M0,${y0} C50,${y0} 50,${y1} 100,${y1} L100,${y1 + high} C50,${y1 + high} 50,${y0 + high} 0,${y0 + high} Z`

export function drawingOf({ sources, stations, standing, live }: FlowPicture): Drawing {
  const station = WIDTHS.stations / stations.length
  const queueAt = WIDTHS.sources + WIDTHS.streams
  const stationsAt = queueAt + WIDTHS.queue + WIDTHS.stream
  const liveAt = stationsAt + WIDTHS.stations + WIDTHS.stream
  const center = (region: Region): number | null => {
    if (region === 'sources') return WIDTHS.sources / 2
    if (region === 'queue') return queueAt + WIDTHS.queue / 2
    if (region === 'live') return liveAt + WIDTHS.live / 2
    const at = stations.findIndex((one) => one.id === region)
    return at < 0 ? null : stationsAt + (at + 0.5) * station
  }

  const columns = standing.map((panel) => Math.ceil(panel.cards.length / CARD_ROWS))
  const all = columns.reduce((sum, count) => sum + count, 0) || 1
  const share = columns.map((count) => (count / all) * 100)
  const ties = standing.flatMap(({ region }, i) => {
    const to = center(region)
    const wide = share[i] ?? 0
    const left = share.slice(0, i).reduce((sum, width) => sum + width, 0)
    // a bracket under the whole panel, and from its middle the line to the place
    const from = left + wide / 2
    return to === null
      ? []
      : [{ region, path: `M${left + 1},0 V25 H${left + wide - 1} V0 M${from},25 C${from},70 ${to},50 ${to},100` }]
  })

  const row = 100 / Math.max(1, sources.length)
  const most = Math.max(1, ...sources.map((source) => source.count))
  const total = sources.reduce((sum, source) => sum + source.count, 0)
  // one scale for every stream of the picture
  const scale = Math.min((row * ROW_FILL) / most, SIDE_FILL / Math.max(1, total, live.shipped))
  let into = 50 - (total * scale) / 2
  const streams = sources.map(({ id, count }, i) => {
    const middle = (i + 0.5) * row
    const high = count * scale
    if (count === 0) return { id, path: `M0,${middle} C50,${middle} 50,${into} 100,${into}`, none: true }
    const path = curve(middle - high / 2, into, high)
    into += high
    return { id, path, none: false }
  })

  return {
    belt: [
      percent(WIDTHS.sources),
      percent(WIDTHS.streams),
      percent(WIDTHS.queue),
      percent(WIDTHS.stream),
      ...stations.map(() => percent(station)),
      percent(WIDTHS.stream),
      percent(WIDTHS.live),
    ].join(' '),
    panels: share.map(percent).join(' '),
    columns,
    ties,
    streams,
    through: percent(live.shipped * scale),
    back: { left: percent(queueAt + WIDTHS.queue / 2), right: percent(100 - liveAt - WIDTHS.live / 2) },
  }
}

// -- the list behind a count ---------------------------------------------------------------------------------------------

const LIST_TITLES: Record<FlowListKey, string> = {
  all: 'All that came in',
  chats: 'Your chats and filings',
  plans: 'Plans',
  alerts: 'Alerts and signals',
  upkeep: 'Upkeep loops',
  marks: 'Marks and comments',
  agents: 'Other agents',
  other: 'Other',
  red_landings: 'Landings refused by their tests',
  regressions: 'Broke again once live',
  rollbacks: 'Deploys put back',
  repairs: 'Faults filed as new work',
}

/** A shift's own words with its parts apart. */
export const shiftWords = (text: string | null): string => text?.split(' - ').join(' · ') ?? 'It left no words.'

export const listTitle = (of: FlowListKey): string => LIST_TITLES[of]

const FATE_WORDS = { became: null, without: 'led to no work', waiting: 'not decided yet' } as const

export interface FlowListRow {
  key: string
  /** null: it is no Issue, or not yet */
  number: number | null
  title: string
  words: string
}

export interface FlowListView {
  /** null: it could not be read */
  total: string | null
  rows: FlowListRow[]
  /** what the rows leave out, in words */
  rest: string | null
}

export function flowListView(model: FlowListModel, now: number): FlowListView {
  const { total, otherWork, entries } = model
  const older = (total ?? 0) - otherWork - entries.length
  const rest = [older > 0 ? `${n(older)} older` : null, otherWork > 0 ? `${n(otherWork)} of other work` : null].filter(
    Boolean,
  )
  return {
    total: total === null ? null : n(total),
    rows: entries.map((entry, i) => ({
      key: `${entry.at}-${i}`,
      number: entry.issue === null ? null : numberOf(entry.issue),
      title: entry.title,
      words: [entry.product, timeWords(entry.at, now), entry.fate && FATE_WORDS[entry.fate]]
        .filter(Boolean)
        .join(' · '),
    })),
    rest: rest.length > 0 ? `Not listed: ${rest.join(' and ')}` : null,
  }
}
