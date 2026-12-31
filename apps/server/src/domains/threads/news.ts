import { whenWords } from '@software-factory/contract'
import type { Measurement, PlanClosingCard } from '@software-factory/contract'
import type { Key } from '../../kernel/keys.ts'

/**
 * The news of a chat's plan: it is over, or it waits and its holder is `stopped`, or one step of it has stood still for an
 * hour with steps behind it. Waiting for the owner, a date or another plan is none. The text is made by code from the record.
 */

/** Where a plan a chat holds stands, as the news reads it. `other`: anything that is no news. */
export type PlanNewsState = 'over' | 'stopped' | 'other'

export interface PlanLook {
  /** `<project>/<plan>` */
  ref: string
  name: string
  state: PlanNewsState
  /** whether it keeps its chat open: rows in work or waiting, bar a dated reading */
  holds: boolean
  /** the latest date of its readings, else the earliest it waits for; null: none is known */
  until: Date | null
  /** since when that state stands */
  since: Date | null
  /** of a stopped plan: the rows that stopped it */
  rows: readonly { key: string | null; title: string; why: string | null }[]
  /** of a finished plan: its closing card */
  card: PlanClosingCard | null
  /** of a plan being built or waiting: the step standing still for an hour with the most behind it; null: none, or not asked */
  still: PlanStill | null
}

export interface PlanStill {
  /** the step's node id */
  id: string
  key: string | null
  title: string
  /** what it waits for, since when included (`read/step-waits.ts`) */
  words: string
  since: Date
  /** how many open steps wait behind it */
  behind: number
}

/** The start of the ids of a plan's messages: the server's own. */
export const PLAN_IDS = 'plan:'

/**
 * By when the change was seen, never by the plan's `since`: that is empty for a stop of unfiled rows and can be the same
 * for a second stop. Once for each change holds by what the pass saw last, stored in the transaction of the message.
 */
export const planNewsId = (look: Pick<PlanLook, 'ref' | 'state'>, seenAt: Date): Key =>
  `${PLAN_IDS}${look.ref}:${look.state}:${seenAt.toISOString()}` as Key

/** Once a step for good: the id carries no time. */
export const planStillId = (look: Pick<PlanLook, 'ref'>, still: Pick<PlanStill, 'id'>): Key =>
  `${PLAN_IDS}${look.ref}:held:${still.id}` as Key

export function planStillText(look: Pick<PlanLook, 'ref' | 'name'>, still: PlanStill): string {
  const step = still.key === null ? still.title : `${still.key} ${still.title}`
  const waits = still.behind === 1 ? '1 step waits' : `${still.behind} steps wait`
  return (
    `Plan ${look.name} (${look.ref}): ${step} stands still: ${still.words.replace(/\.$/, '')}. ${waits} behind it. ` +
    'Do what you may to free it, else tell him in one line what holds it and when it ends.'
  )
}

const figure = (one: Measurement): string =>
  `- ${one.figure}: ${one.now} (${one.verdict}${one.target === undefined ? '' : `, target ${one.target}`})`

function cardLines(card: PlanClosingCard): string[] {
  return [
    `Closing card: ${card.verdict.replace('_', ' ')}.`,
    ...card.figures.map(figure),
    ...card.notReached.map((one) => `- not reached: ${one.title} (${one.why}${one.reason ? `, ${one.reason}` : ''})`),
    ...card.elsewhere.map((one) => `- still open beside it: ${one.issue} ${one.title}`),
    ...card.left.map((one) => `- open ${one.kind} of ${one.issue}: ${one.text}`),
  ]
}

export function planNewsText(look: PlanLook): string {
  const since = look.since ? ` since ${whenWords(look.since)}` : ''
  const head = `Plan ${look.name} (${look.ref}) is ${look.state === 'over' ? 'over' : 'stopped'}${since}.`
  const rows = look.rows.map((row) => `- ${row.key ?? row.title}: ${row.title}${row.why ? `: ${row.why}` : ''}`)
  return [head, ...rows, ...(look.card ? cardLines(look.card) : [])].join('\n')
}
