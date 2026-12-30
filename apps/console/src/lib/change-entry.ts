import type { AtWorkAgent, ChainNode, QueueListEntry, ReadIssueDetail, ReadShipLine } from '@software-factory/contract'
import { AT_WORK_STATIONS, NOW_WORDS, STATE_LABELS } from '@software-factory/contract'
import { format } from './format.ts'
import { figureWords, stayOf } from './stay.ts'
import { whenWords } from './library.ts'
import { WHY_WORDS } from './work.ts'

/**
 * One change as its panel says it: the path's last word, the line on where it stands, the station, and the facts. One
 * model, so the panel is the same wherever it was opened from. Pure.
 */

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

export const STATIONS: readonly string[] = [
  NOW_WORDS.building,
  NOW_WORDS.checking,
  NOW_WORDS.reviewing,
  NOW_WORDS.landing,
  NOW_WORDS.goingLive,
  NOW_WORDS.proving,
].map(({ word }) => capital(word))
/** The last station: watched after it shipped. */
const PROVING = STATIONS.length - 1

export interface EntryReads {
  issue: ReadIssueDetail
  /** the agent at work on it, while it works */
  agent?: AtWorkAgent | undefined
  /** when its watch ends, while it is proven */
  until?: string | null | undefined
  /** its line in the queue, while it waits for a start */
  queued?: QueueListEntry | undefined
  now: number
}

/** What the word of where a change stands is made of. */
interface StandsReads {
  issue: Pick<ReadIssueDetail, 'state' | 'outcome' | 'reason' | 'waitingOnOwner'>
  agent?: AtWorkAgent | undefined
}

export interface Line {
  strong: string
  quiet: string | null
  /** amber: stuck or waiting for him */
  warn: boolean
}

export interface ChangeEntry {
  /** where it stands, in one word: the path's end */
  word: string
  /** what he gets once it shipped, else why it is wanted */
  result: string | null
  /** how far along the stations it is (`STATIONS.length`: all behind it); null where none applies */
  station: number | null
  line: Line | null
  said: { words: string; at: string } | null
  facts: { label: string; value: string }[]
}

/** The time of day today, else the day it was: a bare 14:52 of last week reads as today's. */
function clock(iso: string, now: number): string {
  const words = whenWords(iso, now)
  return words.replace(/^today /, '')
}

export const newestShip = (issue: Pick<ReadIssueDetail, 'shipping'>): ReadShipLine | undefined =>
  issue.shipping.findLast((ship) => ship.result === 'accepted')

const SEEN_WORDS: Partial<Record<NonNullable<ReadShipLine['seenBy']>, string>> = {
  him: 'for you',
  others: 'for others',
  library: "for the library's users",
  agents: 'for the agents',
}

function shippedQuiet(issue: ReadIssueDetail, ship: ReadShipLine): string | null {
  const who = ship.seenBy === undefined ? null : (SEEN_WORDS[ship.seenBy] ?? null)
  const { tried, live } = issue.shown ?? { tried: null, live: null }
  const how =
    tried === 'live' ? (live ? `tried ${live}` : 'tried live') : tried === 'tested' ? 'tested, not tried' : null
  const words = [who, how].filter(Boolean).join(', ')
  return words === '' ? null : words
}

/** A wait is his, his own pause, or set aside for something that is not him. */
function waitWord(issue: Pick<ReadIssueDetail, 'reason' | 'waitingOnOwner'>): string {
  const word = issue.waitingOnOwner
    ? NOW_WORDS.asksYou
    : issue.reason === 'paused'
      ? NOW_WORDS.pausedByYou
      : NOW_WORDS.setAside
  return capital(word.word)
}

const minutesWords = (minutes: number): string => `${Math.round(minutes)} min`

function stationOf({ issue, agent }: StandsReads): number | null {
  if (issue.state === 'watching') return PROVING
  if (issue.state === 'closed') return issue.outcome === 'done' ? STATIONS.length : null
  if (!agent || agent.station === 'unknown') return null
  return AT_WORK_STATIONS.indexOf(agent.station)
}

function lineOf(reads: EntryReads, station: number | null): Line | null {
  const { issue, agent, queued, until, now } = reads
  if (issue.state === 'closed') {
    if (issue.outcome !== 'done') return { strong: capital(issue.outcome ?? 'closed'), quiet: null, warn: false }
    const ship = newestShip(issue)
    if (!ship) return { strong: 'Done', quiet: null, warn: false }
    return { strong: `Shipped ${whenWords(ship.at, now)}`, quiet: shippedQuiet(issue, ship), warn: false }
  }
  if (issue.state === 'queued' || issue.state === 'settling') {
    if (!queued) return { strong: STATE_LABELS.queued, quiet: null, warn: false }
    if (queued.canStart)
      return {
        strong: queued.next ? 'Starts next' : STATE_LABELS.canStart,
        quiet: queued.ends?.words ?? null,
        warn: false,
      }
    return {
      strong: queued.pause ? capital(NOW_WORDS.pausedByYou.word) : 'Cannot start yet',
      quiet: queued.ends?.words ?? queued.reasons[0]?.words ?? null,
      warn: false,
    }
  }
  if (issue.state === 'watching')
    return { strong: STATE_LABELS.proving, quiet: until ? `until ${clock(until, now)}` : null, warn: false }
  if (issue.state === 'waiting') {
    const bare = issue.reason === null || issue.reason === 'paused'
    return {
      strong: waitWord(issue),
      quiet: bare ? null : (WHY_WORDS[issue.reason ?? ''] ?? null),
      warn: issue.waitingOnOwner,
    }
  }
  // at building one stay is no one visit: the words of `lib/stay.ts`, as the Overview and Flow say them
  if (agent?.station === 'building' && (agent.long ?? agent.stuck) && station !== null) {
    const stay = stayOf(agent, STATIONS[station] ?? '', now)
    if (stay) return { strong: stay.words, quiet: stay.figure, warn: agent.stuck }
  }
  if (agent?.stuck && station !== null && agent.hereMinutes !== null)
    return {
      strong: `${STATIONS[station]} for ${minutesWords(agent.hereMinutes)}`,
      quiet: figureWords(agent.station, agent.usualMinutes, agent.stayMinutes),
      warn: true,
    }
  return null
}

function wordOf({ issue }: StandsReads, station: number | null): string {
  if (issue.state === 'closed') return issue.outcome === 'done' ? 'Shipped' : capital(issue.outcome ?? 'closed')
  if (issue.state === 'queued' || issue.state === 'settling') return STATE_LABELS.queued
  if (issue.state === 'waiting') return waitWord(issue)
  return station === null ? STATE_LABELS.atWork : (STATIONS[station] ?? STATE_LABELS.atWork)
}

/** A change another page links to, in the word of its own page: its state, never the state of the wait on it. */
export function linkedWord(node: ChainNode, agent?: AtWorkAgent): string {
  if (node.kind === 'row') return 'Planned'
  const reads: StandsReads = {
    issue: {
      state: node.state as ReadIssueDetail['state'],
      outcome: node.ended ?? null,
      reason: node.waitReason,
      waitingOnOwner: node.onOwner ?? false,
    },
    agent,
  }
  return wordOf(reads, stationOf(reads))
}

/** What the time here stands against; at building a long stay's line says it already. */
function againstWords(agent: AtWorkAgent): string | null {
  // a long build's line says its figure already
  if (agent.station === 'building' && (agent.long ?? agent.stuck)) return null
  return figureWords(agent.station, agent.usualMinutes, agent.stayMinutes)
}

function factsOf({ issue, agent, queued }: EntryReads): ChangeEntry['facts'] {
  const seat = issue.ranOn ?? issue.leadSeat ?? null
  const plan = issue.planName ?? issue.plan?.split('/').at(-1) ?? queued?.plan ?? null
  const here =
    agent?.hereMinutes == null
      ? null
      : [minutesWords(agent.hereMinutes), againstWords(agent)].filter(Boolean).join(', ')
  const cost = issue.state === 'closed' ? issue.insights.cost : null
  const rows: [string, string | null][] = [
    ['Product', agent?.product ?? queued?.product ?? issue.repoName],
    ['Plan', plan],
    ['Agent', seat === null ? null : `${capital(seat.tier)}, ${seat.effort}`],
    ['Here', here],
    ['Cost', cost === null || cost === 0 ? null : format.money(cost, 'USD', { currencyDisplay: 'narrowSymbol' })],
  ]
  return rows.flatMap(([label, value]) => (value === null ? [] : [{ label, value }]))
}

export function changeEntry(reads: EntryReads): ChangeEntry {
  const { issue, agent } = reads
  const station = stationOf(reads)
  const sentence = issue.state === 'closed' ? newestShip(issue)?.sentence : undefined
  return {
    word: wordOf(reads, station),
    result: sentence ?? issue.why,
    station,
    line: lineOf(reads, station),
    // a finished change keeps no agent's line: what there is now says it
    said: agent && issue.state !== 'closed' ? { words: agent.say.words, at: clock(agent.say.at, reads.now) } : null,
    facts: factsOf(reads),
  }
}

/** The filed facts of one name, a line each. */
export const factLines = (issue: Pick<ReadIssueDetail, 'facts'>, name: string): string[] =>
  (issue.facts ?? [])
    .filter((fact) => fact.name === name)
    .flatMap((fact) => fact.value.split('\n'))
    .map((line) => line.trim())
    .filter(Boolean)

/** The place a path starts with: the page the panel was opened over. */
export function placeWords(pathname: string): string {
  const [, first = '', second] = pathname.split('/')
  if (first === '') return 'Overview'
  if (first === 'work') return second === 'flow' ? 'Work / Flow' : 'Work'
  if (first === 'chats') return second === undefined ? 'All chats' : 'Chat'
  if (first === 'products' && second === undefined) return 'Products'
  return capital(first.replaceAll('-', ' '))
}
