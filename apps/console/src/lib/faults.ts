import { FAULT_CARD_KEPT_MS, type Fault, type FaultsModel, type FaultSteps } from '@software-factory/contract'
import { timeWords } from './sealed.ts'

/** The words of what is broken (`GET /v1/faults`), as pure functions: the cards, their strip and "Went wrong". */

/** How many cards stand before the rest is one line. */
export const CARDS_SHOWN = 3

const STATION_WORDS = {
  unstarted: 'an agent has not started on it',
  working: 'an agent is on it',
  waiting: 'the agent on it waits',
  watching: 'an agent checks the repair',
  closed: 'the repair is done',
} as const satisfies Record<NonNullable<Fault['onIt']>['station'], string>

/** A step of a fault as the strip draws it. */
export interface StepView {
  key: keyof FaultSteps
  label: string
  /** null: not known, or not yet */
  time: string | null
  /** `known`: it happened; `unknown`: nobody knows when; `open`: not yet, and the fault lasts */
  state: 'known' | 'unknown' | 'open'
}

const STEP_LABELS: readonly (readonly [keyof FaultSteps, string])[] = [
  ['change', 'Change before'],
  ['down', 'Down'],
  ['seen', 'Seen'],
  ['repair', 'Repair at work'],
  ['wayBack', 'Way back'],
  ['up', 'Up again'],
]

function stepsOf(steps: FaultSteps, ended: boolean, now: number): StepView[] {
  const last = STEP_LABELS.findLastIndex(([key]) => steps[key] !== null)
  return STEP_LABELS.map(([key, label], i) => {
    const at = steps[key]
    const state = at !== null ? 'known' : !ended && i > last ? 'open' : 'unknown'
    return { key, label, state, time: at === null ? null : timeWords(at, now) }
  })
}

export interface FaultCard {
  id: string
  projects: readonly string[]
  what: string
  ended: boolean
  /** "since 13:33", or "up again since 14:41" */
  since: string
  onIt: { issue: number; words: string } | null
  looksAgain: string | null
  matter: { id: string; act: string } | null
  /** what stands where no matter of his does: a signed-out account is his to sign in, with or without one */
  rest: string
  steps: StepView[]
  /** the change before it, where one is known */
  change: { issue: number; title: string | null } | null
}

/** The strip of one fault. */
export const faultSteps = (fault: Fault, now: number): StepView[] => stepsOf(fault.steps, fault.endedAt !== null, now)

function cardOf(fault: Fault, now: number): FaultCard {
  const ended = fault.endedAt !== null
  return {
    id: fault.id,
    projects: fault.projects,
    what: fault.what,
    ended,
    since:
      fault.endedAt === null
        ? `since ${timeWords(fault.since, now)}`
        : `up again since ${timeWords(fault.endedAt, now)}`,
    onIt: ended || !fault.onIt ? null : { issue: fault.onIt.issue, words: STATION_WORDS[fault.onIt.station] },
    looksAgain: ended || fault.lookAgainAt === null ? null : `looks again at ${timeWords(fault.lookAgainAt, now)}`,
    matter: ended ? null : fault.matter,
    rest: fault.kind === 'login' ? 'Only you can sign it in again' : 'Nothing for you to do',
    steps: stepsOf(fault.steps, ended, now),
    change: fault.change,
  }
}

/** The cards: what lasts, and for an hour what ended. The server's order stands. */
export function faultCards(model: Pick<FaultsModel, 'faults'>, now: number): FaultCard[] {
  return model.faults
    .filter((fault) => fault.endedAt === null || now - Date.parse(fault.endedAt) < FAULT_CARD_KEPT_MS)
    .map((fault) => cardOf(fault, now))
}

export interface WrongLine {
  id: string
  open: boolean
  what: string
  /** "Since 14:31. An agent is on it." or "11:10, over at 11:24" */
  words: string
}

/** "Went wrong": everything open or open in the last day, in the server's order. */
export function wrongLines(model: Pick<FaultsModel, 'faults'>, now: number): WrongLine[] {
  return model.faults.map((fault) => {
    const open = fault.endedAt === null
    const station = fault.onIt ? STATION_WORDS[fault.onIt.station] : null
    return {
      id: fault.id,
      open,
      what: fault.what,
      words:
        fault.endedAt === null
          ? `Since ${timeWords(fault.since, now)}${station ? `, ${station}` : ''}`
          : `${timeWords(fault.since, now)}, up again ${timeWords(fault.endedAt, now)}`,
    }
  })
}
