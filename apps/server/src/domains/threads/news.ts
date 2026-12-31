import { whenWords } from '@software-factory/contract'
import type { Measurement, PlanClosingCard } from '@software-factory/contract'
import type { Key } from '../../kernel/keys.ts'
import { type Shipped, shipLine } from './orders.ts'
import type { PlanClosed } from './thread.ts'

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

/** `done`: the lines of steps that closed since the plan's news was last told, above an over plan's closing card. */
export function planNewsText(look: PlanLook, done: readonly string[] = []): string {
  const since = look.since ? ` since ${whenWords(look.since)}` : ''
  const head = `Plan ${look.name} (${look.ref}) is ${look.state === 'over' ? 'over' : 'stopped'}${since}.`
  const rows = look.rows.map((row) => `- ${row.key ?? row.title}: ${row.title}${row.why ? `: ${row.why}` : ''}`)
  return [head, ...rows, ...done, ...(look.card ? cardLines(look.card) : [])].join('\n')
}

/**
 * The steps of a plan that closed and are not told yet: one message lists them as done, and an over plan's closing card takes
 * the same lines above it. A step's ship says its words, its look address and how it was tried (\`shipLine\`).
 */

/** What marks a built message's id; the time after it is the end of the window the message tells. */
export const BUILT_MARK = ':built:'
/** What marks an over plan's message: its id's time is the end of the window it tells too. */
export const OVER_MARK = ':over:'
/** Steps that closed before this day are not told: a plan's steps closed before the news began are seen, not told. */
export const BUILT_SINCE = new Date('2026-12-31T00:00:00Z')
/** How many steps a message names; the rest are counted. */
const DONE_LINES = 20
const LOOPBACK = /^(?:https?:\/\/)?(?:localhost(?![\w.-])|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])/i

/** Whether a ship's look address is one the owner can open: a look address that is not a loopback one. */
export function hasLookAddress(ship: Shipped): boolean {
  const look = ship.look?.trim() ?? ''
  return look !== '' && !LOOPBACK.test(look)
}

/** The id of the message that tells the steps closed up to \`to\`. */
export const builtId = (ref: string, to: Date): Key => `${PLAN_IDS}${ref}:built:${to.toISOString()}` as Key

/** The end of the window a built message tells: the time in its id. */
export const builtAt = (id: string): Date => new Date(/:(?:built|over):(.+)$/.exec(id)?.[1] ?? '')

/** The lines of steps done: each with its ship's words, the first 20, then how many more. */
export function doneLines(closed: readonly PlanClosed[], ships: ReadonlyMap<string, Shipped>): string[] {
  const lines = closed.slice(0, DONE_LINES).map((one) => {
    const ship = ships.get(one.issue)
    return `- done: ${one.title} (${one.issue})${ship ? `: ${shipLine(ship)}` : ''}`
  })
  const more = closed.length - DONE_LINES
  return more > 0 ? [...lines, `- and ${more} more`] : lines
}

/** The text of a built message: the steps done since the last word, each a line. */
export function builtText(
  look: Pick<PlanLook, 'ref' | 'name'>,
  closed: readonly PlanClosed[],
  ships: ReadonlyMap<string, Shipped>,
): string {
  const n = closed.length
  const head = `Plan ${look.name} (${look.ref}): ${n} ${n === 1 ? 'step is' : 'steps are'} done since the last word:`
  return [head, ...doneLines(closed, ships)].join('\n')
}
