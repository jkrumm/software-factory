import {
  type Headline,
  type HeadlinePart,
  limitInSentence,
  type PulseModel,
  type RunwayFigure,
  runwayRangeWords,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { type HorizonOptions } from './horizon.ts'
import { countYours } from './needs.ts'
import { loadProjects } from './project-page.ts'
import { readRunway } from './runway.ts'
import { readShipSplit } from './ship-split.ts'

/**
 * The factory in one sentence: the Pulse carries it and the daily letter reads it here, neither builds one of its own.
 * `headlineOf` is pure over the figures; `readHeadline` reads them. It holds counts and reason words only, no project's.
 */

export interface HeadlineFacts {
  /** Issues shipped in the last 24 hours, and those of them a plan row filed or adopted */
  shipped24: number
  planned24: number
  /** what waits on the owner (`countYours`) */
  yours: number
  /** the runway in all (`read runway`); `unread`: the queue reasons were not read */
  runway: Pick<RunwayFigure, 'running' | 'ready' | 'blocked' | 'days'> | 'unread'
  /** the Pulse's own likely limit; null: none; `unread`: the queue reasons were not read, so none is known */
  limit: PulseModel['limit'] | 'unread'
}

const shippedWords = (shipped: number, planned: number): string =>
  shipped === 0 ? 'nothing shipped in 24 h' : `${shipped} shipped in 24 h, ${planned} of them planned`

const yoursWords = (yours: number): string => {
  if (yours === 0) return 'nothing waits on you'
  return yours === 1 ? '1 thing waits on you' : `${yours} things wait on you`
}

const runwayWords = (runway: HeadlineFacts['runway']): string => {
  if (runway === 'unread') return 'the runway is unread'
  if (runway.running + runway.ready + runway.blocked === 0) return 'no work is left'
  return runway.days === null ? 'the runway is unknown' : `the work lasts ${runwayRangeWords(runway.days)}`
}

/** Every reason of the limit, by the names the Engine card gives them. */
function limitWords(limit: HeadlineFacts['limit']): string {
  if (limit === 'unread') return 'what limits the engine is unread'
  if (!limit?.reasons.length) return 'nothing limits the engine'
  return `the engine is limited by ${limit.reasons.map(limitInSentence).join(' and ')}`
}

export function headlineOf(facts: HeadlineFacts): Headline {
  const parts: HeadlinePart[] = [
    { text: shippedWords(facts.shipped24, facts.planned24), target: 'board' },
    { text: yoursWords(facts.yours), target: 'needs' },
    { text: runwayWords(facts.runway), target: 'board' },
    { text: limitWords(facts.limit), target: 'capacity' },
  ]
  return { line: parts.map((part) => part.text).join(' · '), parts }
}

/** The headline over the database and the limit of the Pulse read beside it. Read-only SQL. */
export async function readHeadline(
  sql: SQL,
  options: HorizonOptions & { limit: PulseModel['limit'] },
): Promise<Headline> {
  const { limit, ...runwayOptions } = options
  // without the queue reasons a queued Issue's hold or limit is unknown, and held rows would count as queued work
  const queueRead = options.queue != null
  const projects = await loadProjects(sql)
  const [split, yours, runway] = await Promise.all([
    // work repos count: the figures name nothing of theirs
    readShipSplit(sql, { now: options.now, days: 1, projects }),
    countYours(sql),
    queueRead ? readRunway(sql, runwayOptions) : null,
  ])
  const planned24 = split.projects.reduce((total, p) => total + p.planned, 0)
  const upkeep24 = split.projects.reduce(
    (total, p) => total + Object.values(p.upkeep).reduce((sum, count) => sum + count, 0),
    0,
  )
  return headlineOf({
    shipped24: planned24 + upkeep24,
    planned24,
    yours,
    runway: runway?.all ?? 'unread',
    limit: queueRead ? limit : 'unread',
  })
}
