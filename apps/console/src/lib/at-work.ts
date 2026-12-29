import {
  AT_WORK_STATIONS,
  type AtWork,
  type AtWorkAgent,
  type AtWorkStation,
  type LimitKind,
  type NowLimit,
  type NowModel,
  type YoursModel,
  NOW_WORDS,
  STATE_LABELS,
} from '@software-factory/contract'
import { ageShort } from './age.ts'
import { format } from './format.ts'
import { numberOf } from './flow.ts'
import { agentsOld } from './now.ts'
import { FAILED, LOADING, type Reading, seal, timeWords } from './sealed.ts'
import { REASON_WORDS } from './work.ts'

// The belt of stations and the list of agents at work, as pure functions over `GET /v1/at-work` (and the now read for what
// no agent has yet, and what shipped). Nothing here fetches or draws; every value leaves as a sealed `Reading`.

/** The belt in its order: Proving stands apart at the end, and Not known is last and absent while empty. */
const BELT_STATIONS = ['queued', ...AT_WORK_STATIONS.slice(0, -1), 'shipped', 'proving', 'unknown'] as const
export type BeltStation = (typeof BELT_STATIONS)[number]

export const STATION_NAMES = {
  queued: STATE_LABELS.queued,
  building: 'Building',
  checking: 'Checking',
  reviewing: 'Reviewing',
  landing: 'Landing',
  going_live: 'Going live',
  shipped: 'Shipped, 24\u00a0h',
  proving: STATE_LABELS.proving,
  unknown: 'Not known',
} as const satisfies Record<BeltStation, string>

/** More squares than this in a station are a number and a bar. */
export const SQUARES_MOST = 24

/** Where each limit holds the factory back. A new kind fails `tsc` until it has its line. */
const LIMIT_STATION = {
  quiet: null,
  idle: null,
  memory: 'queued',
  accounts: 'queued',
  places: 'queued',
  processor: 'queued',
  ramp: 'queued',
  merge: 'landing',
  ci: 'landing',
  other: null,
  unknown: null,
} as const satisfies Record<LimitKind, BeltStation | null>

export const limitStation = (limit: Pick<NowLimit, 'kind'> | null): BeltStation | null =>
  (limit && (LIMIT_STATION as Partial<Record<string, BeltStation | null>>)[limit.kind]) || null

const count = (n: number): string => format.number(n)
const OTHER = 'Other'

/** Minutes since a time; null where nothing says. */
const minutesSince = (at: string | null, now: number): number | null =>
  at === null ? null : Math.max(0, (now - Date.parse(at)) / 60_000)

const span = (minutes: number): string => ageShort(minutes * 60_000)

/** A usual time, a tenth of a minute as the read rounds it. */
const usualWords = (minutes: number): string => (minutes < 1 ? '<1 min' : span(minutes))

export interface Square {
  issue: string
  number: number
  agent: string | null
  /** what a pointer on it reads: title, product, since when */
  words: string
  /** `act`: stuck where an act of his helps; `stuck`: longer than usual and nothing for him to do */
  /** `live`: the Flow room's, a change that arrived; no agent is on it */
  tone: 'plain' | 'stuck' | 'act' | 'live'
}

export interface Station {
  id: BeltStation
  name: string
  /** null: not read */
  count: number | null
  squares: Square[]
  /** the present limit stands here */
  limit: boolean
  /** Queued's two halves in words, and how many of them can start */
  split: string | null
  canStart: number | null
}

export function squareOf(agent: AtWorkAgent, acts: ReadonlySet<string>, now: number): Square {
  const since = agent.since === null ? 'since when is not known' : `since ${timeWords(agent.since, now)}`
  return {
    issue: agent.issue,
    number: numberOf(agent.issue),
    agent: agent.agent,
    words: [agent.title, agent.product ?? OTHER, since].join(' · '),
    tone: !agent.stuck ? 'plain' : acts.has(agent.issue) ? 'act' : 'stuck',
  }
}

/** The longest at its station first; one with no time last. */
export const longestFirst = (a: AtWorkAgent, b: AtWorkAgent): number =>
  (a.since === null ? Number.POSITIVE_INFINITY : Date.parse(a.since)) -
  (b.since === null ? Number.POSITIVE_INFINITY : Date.parse(b.since))

/** Ages count up to now, and never from before the answer: the page's clock ticks every few seconds and can lag it. */
const readingTime = (work: AtWork, clock: number): number => Math.max(clock, Date.parse(work.at))

/** The stations of the belt from one reading of each answer; `Not known` only while somebody stands there. */
export function beltStations(now: NowModel, work: AtWork, acts: ReadonlySet<string>, clock: number): Station[] {
  const upTo = readingTime(work, clock)
  const limited = limitStation(now.limit)
  const at = Map.groupBy(work.agents.toSorted(longestFirst), (agent) => agent.station)
  const { canStart, queued, shipped24h } = now.counts
  const station = (
    id: BeltStation,
    n: number | null,
    squares: Square[] = [],
    split: string | null = null,
  ): Station => ({
    id,
    name: STATION_NAMES[id],
    count: n,
    squares,
    limit: id === limited,
    split,
    canStart: id === 'queued' ? canStart : null,
  })
  return BELT_STATIONS.flatMap((id): Station[] => {
    if (id === 'queued') {
      // the rest of the station's number cannot start yet: said once, by the number
      const split = canStart === null ? null : `${count(canStart)} ${NOW_WORDS.canStart.word}`
      return [station(id, queued, [], split)]
    }
    if (id === 'shipped') return [station(id, shipped24h)]
    if (id === 'proving') return [station(id, work.proving.length)]
    const agents = at.get(id) ?? []
    if (id === 'unknown' && agents.length === 0) return []
    return [
      station(
        id,
        agents.length,
        agents.map((agent) => squareOf(agent, acts, upTo)),
      ),
    ]
  })
}

type Query<D> = { data: D | undefined; isError: boolean }

/** The changes an act of his helps: those a matter is about and those it holds back. A matter he put off is in neither. */
export const actsOf = (yours: Pick<YoursModel, 'matters'> | undefined): Set<string> =>
  new Set((yours?.matters ?? []).flatMap((matter) => [...matter.about, ...matter.holds.issues]))

/** The belt is read from two answers: it is as old as the older one, and grey as a whole where either is. */
export function beltReading(
  now: Query<NowModel>,
  work: Query<AtWork>,
  acts: ReadonlySet<string>,
  clock: number,
): Reading<Station[]> {
  if (!now.data || !work.data) return now.isError || work.isError ? FAILED : LOADING
  const parts = [now.data.parts.work, now.data.parts.queue, now.data.parts.clock]
  const read = [work.data.at, ...parts.flatMap((part) => part.readAt ?? [])]
  const [oldest] = read.toSorted((a, b) => Date.parse(a) - Date.parse(b))
  return seal(beltStations(now.data, work.data, acts, clock), {
    at: oldest ?? null,
    old: agentsOld(now.data, work.data, clock),
  })
}

// -- the list ------------------------------------------------------------------------------------------------------------

export interface AtWorkRow {
  id: string
  number: number
  agent: string | null
  title: string
  product: string
  station: AtWorkStation
  /** minutes at this station in all its visits; null where nothing says */
  here: number | null
  all: number | null
  usual: number | null
  stuck: boolean
  /** "42 min", and "42 min, usually 6 min" for a stuck one */
  hereWords: string
  allWords: string
  usualWords: string
}

export interface WaitingRow {
  id: string
  number: number
  title: string
  product: string
  words: string
}

export interface AtWorkList {
  rows: AtWorkRow[]
  aside: WaitingRow[]
  proving: WaitingRow[]
}

const DASH = '–'

function rowOf(agent: AtWorkAgent, now: number): AtWorkRow {
  const here = agent.hereMinutes
  const all = minutesSince(agent.startedAt, now)
  const { workedMinutes: worked, waitedMinutes: waited } = agent
  const apart =
    worked != null && waited != null && waited >= 1 ? ` (${span(worked)} worked, ${span(waited)} waited)` : ''
  const hereWords = here === null ? DASH : `${span(here)}${apart}`
  return {
    id: agent.issue,
    number: numberOf(agent.issue),
    agent: agent.agent,
    title: agent.title,
    product: agent.product ?? OTHER,
    station: agent.station,
    here,
    all,
    usual: agent.usualMinutes,
    stuck: agent.stuck,
    hereWords:
      agent.stuck && agent.usualMinutes !== null
        ? `${hereWords}, usually ${usualWords(agent.usualMinutes)}`
        : hereWords,
    allWords: all === null ? DASH : span(all),
    usualWords: agent.usualMinutes === null ? DASH : usualWords(agent.usualMinutes),
  }
}

/** What each waiting reason is, in the words of Work's "why"; a kind nobody worded is said as it is stored. */
const waitWords = (reason: string): string => (REASON_WORDS as Partial<Record<string, string>>)[reason] ?? reason

export function atWorkList(work: AtWork, now: number): AtWorkList {
  const at = readingTime(work, now)
  const rank = (station: AtWorkStation) => AT_WORK_STATIONS.indexOf(station)
  const change = (c: AtWork['aside'][number] | AtWork['proving'][number], words: string): WaitingRow => ({
    id: c.issue,
    number: numberOf(c.issue),
    title: c.title,
    product: c.product ?? OTHER,
    words,
  })
  return {
    rows: work.agents
      .toSorted((a, b) => rank(a.station) - rank(b.station) || longestFirst(a, b))
      .map((agent) => rowOf(agent, at)),
    aside: work.aside.map((c) => change(c, `${waitWords(c.reason)}, since ${timeWords(c.since, at)}`)),
    proving: work.proving.map((c) => change(c, c.until === null ? 'no end known' : `until ${timeWords(c.until, at)}`)),
  }
}
