import { FLOW_SOURCES, type FlowListKey, type FlowListModel, type FlowMapModel } from '@software-factory/contract'
import { numberOf } from './flow.ts'
import { format } from './format.ts'
import { timeWords } from './sealed.ts'

// The standing agents of Flow and the lists behind its counts, as pure functions over `GET /v1/flow-map` and its list.

const n = (value: number): string => format.number(value)

/** The part of the picture a standing agent serves, in the order of the way through it. */
export const PARTS = ['sources', 'queue', 'stations', 'live'] as const
export type Served = (typeof PARTS)[number]

export const PART_WORDS: Record<Served, string> = {
  sources: 'Where work comes in',
  queue: 'At the queue',
  stations: 'At the stations',
  live: 'Once it is live',
}

/** An agent on all of it, or on nothing the picture draws, stands with the stations. */
function servedOf(actsOn: string | null): Served {
  if ((FLOW_SOURCES as readonly (string | null)[]).includes(actsOn)) return 'sources'
  if (actsOn === 'can_start' || actsOn === 'cannot_yet') return 'queue'
  return actsOn === 'live' || actsOn === 'proving' ? 'live' : 'stations'
}

export interface StandingCard {
  id: string
  part: Served
  name: string
  does: string
  state: 'awake' | 'asleep' | 'paused' | 'off'
  stateWords: string
  /** why it is paused and until when */
  reason: string | null
  /** when its last shift or pass ended */
  time: string | null
  /** its last act, or why it is paused */
  act: string
  /** acts in the window */
  acts: number
  /** a team member: its charter opens with what it does */
  chartered: boolean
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

function cardOf(agent: Standing, now: number): StandingCard {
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
  const line = lineOf(agent.name, agent.lastLine?.text ?? null)
  return {
    id: agent.id,
    part: servedOf(agent.actsOn),
    name: agent.name,
    does: agent.does,
    state: agent.state,
    stateWords: words[agent.state],
    reason: why === null ? null : sentence(why),
    time: last,
    act: why === null ? (line ?? (last === null ? 'no shift yet' : 'said nothing')) : sentence(why),
    acts: agent.acts,
    chartered: agent.kind === 'member',
  }
}

/** The standing agents of the strip, each with the part it serves. */
export function standingOf(map: FlowMapModel, now: number): StandingCard[] {
  return map.standing.map((agent) => cardOf(agent, now))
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
