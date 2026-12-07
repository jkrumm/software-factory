import { type Headline, type HeadlinePart, type PulseModel, REASONS } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { QueueReasons } from './flow.ts'
import { countYours } from './needs.ts'
import type { ProjectGroups } from './project-groups.ts'
import { loadProjects } from './project-page.ts'
import { readRoadmap, type RoadmapPlans } from './roadmap.ts'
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
  /** the roadmap's fleet figure; null: no row is supply; `unread`: the plans or the queue reasons were not read */
  supplyDays: number | null | 'unread'
  /** the Pulse's own likely limit; null: none; `unread`: the queue reasons were not read, so none is known */
  limit: PulseModel['limit'] | 'unread'
}

const shippedWords = (shipped: number, planned: number): string =>
  shipped === 0 ? 'nothing shipped in 24 h' : `${shipped} shipped in 24 h, ${planned} of them planned`

const yoursWords = (yours: number): string => {
  if (yours === 0) return 'nothing waits on you'
  return yours === 1 ? '1 thing waits on you' : `${yours} things wait on you`
}

const supplyWords = (days: HeadlineFacts['supplyDays']): string => {
  if (days === 'unread') return 'planned supply is unread'
  return days === null ? 'no plan is open' : `planned supply lasts ${days} ${days === 1 ? 'day' : 'days'}`
}

/** The reason words that do not stand as the subject of "limits the engine" as they are. */
const SUBJECTS: Record<string, string> = {
  'the accounts': 'the accounts limit',
  'red line': 'a red line limits',
  'cannot run here': 'work that cannot run here limits',
}

/** The first reason names the limit; the reason table gives its word. */
function limitWords(limit: HeadlineFacts['limit']): string {
  if (limit === 'unread') return 'what limits the engine is unread'
  const reason = limit?.reasons[0]
  if (reason === undefined) return 'nothing limits the engine'
  const word = (REASONS as Record<string, { word: string }>)[reason]?.word ?? reason
  return `${SUBJECTS[word] ?? `${word} limits`} the engine`
}

export function headlineOf(facts: HeadlineFacts): Headline {
  const parts: HeadlinePart[] = [
    { text: shippedWords(facts.shipped24, facts.planned24), target: 'board' },
    { text: yoursWords(facts.yours), target: 'needs' },
    { text: supplyWords(facts.supplyDays), target: 'board' },
    { text: limitWords(facts.limit), target: 'capacity' },
  ]
  return { line: parts.map((part) => part.text).join(' · '), parts }
}

/** The headline over the database, the plans and the limit of the Pulse read beside it. Read-only SQL. */
export async function readHeadline(
  sql: SQL,
  options: {
    now: Date
    limit: PulseModel['limit']
    plans: RoadmapPlans
    queue?: QueueReasons | null
    groups: ProjectGroups
    productsFile: unknown
  },
): Promise<Headline> {
  const { limit, plans, ...roadmapOptions } = options
  // without the queue reasons a queued Issue's hold or limit is unknown, and held rows would count as supply
  const queueRead = options.queue != null
  let plansRead = true
  const projects = await loadProjects(sql)
  const [split, yours, roadmap] = await Promise.all([
    // work repos count: the figures name nothing of theirs
    readShipSplit(sql, { now: options.now, days: 1, projects }),
    countYours(sql),
    readRoadmap(sql, {
      ...roadmapOptions,
      plans: () =>
        plans().catch((error: unknown) => {
          plansRead = false
          throw error
        }),
    }),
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
    supplyDays: queueRead && plansRead ? roadmap.fleet.days : 'unread',
    limit: queueRead ? limit : 'unread',
  })
}
