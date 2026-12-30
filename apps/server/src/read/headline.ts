import {
  type Headline,
  type HeadlinePart,
  type HorizonModel,
  type RunwayFigure,
  type RunwayModel,
  runwayHoursWords,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { type HorizonOptions } from './horizon.ts'
import { countYours } from './needs.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readDrains } from './roadmap.ts'
import { readShipSplit } from './ship-split.ts'

/**
 * The factory in one sentence: the Pulse carries it and the daily letter reads it here, neither builds one of its own.
 * `headlineOf` is pure over the figures; `readHeadline` reads them. It holds counts and the names of products alone, never a work repo's.
 */

export interface HeadlineFacts {
  /** Issues shipped in the last 24 hours, and those of them a plan row filed or adopted */
  shipped24: number
  planned24: number
  /** what waits on the owner (`countYours`) */
  yours: number
  /** what is held behind his items (`read runway`'s `behindYou`) */
  behind: RunwayModel['behindYou']
  /** the runway in all (`read runway`); `unread`: the queue reasons were not read */
  runway: Pick<RunwayFigure, 'running' | 'ready' | 'blocked' | 'hours'> | 'unread'
  /** the products a plan exists for and nothing is queued in, drained ones left out */
  noSupply: readonly string[]
}

const shippedWords = (shipped: number, planned: number): string =>
  shipped === 0 ? 'nothing shipped in 24 h' : `${shipped} shipped in 24 h, ${planned} of them planned`

const yoursWords = (yours: number): string => {
  if (yours === 0) return 'nothing waits on you'
  return yours === 1 ? '1 thing waits on you' : `${yours} things wait on you`
}

const behindWords = ({ issues, items }: HeadlineFacts['behind']): string =>
  `${issues} ${issues === 1 ? 'Issue' : 'Issues'} held behind your ${items} ${items === 1 ? 'item' : 'items'}`

const runwayWords = (runway: HeadlineFacts['runway']): string => {
  if (runway === 'unread') return 'the runway is unread'
  if (runway.running + runway.ready + runway.blocked === 0) return 'no work is queued'
  return runway.hours === null ? 'the runway is unknown' : `work for ${runwayHoursWords(runway.hours)}, then idle`
}

/** How many products the sentence names before it counts the rest. */
const NAMED_PRODUCTS = 3

/** The words of the products with nothing queued; `letterHeadline` leaves them out. */
const NOTHING_QUEUED = 'nothing queued for'
const SEPARATOR = ' · '

const noSupplyWords = (products: readonly string[]): string => {
  const rest = products.length - NAMED_PRODUCTS
  const named = products.slice(0, NAMED_PRODUCTS).join(', ')
  return `${NOTHING_QUEUED} ${named}${rest > 0 ? `, +${rest} more` : ''}`
}

export function headlineOf(facts: HeadlineFacts): Headline {
  const parts: HeadlinePart[] = [
    { text: shippedWords(facts.shipped24, facts.planned24), target: 'board' },
    { text: yoursWords(facts.yours), target: 'needs' },
    ...(facts.behind.issues > 0 ? [{ text: behindWords(facts.behind), target: 'needs' as const }] : []),
    { text: runwayWords(facts.runway), target: 'board' },
    ...(facts.noSupply.length > 0 ? [{ text: noSupplyWords(facts.noSupply), target: 'board' as const }] : []),
  ]
  return { line: parts.map((part) => part.text).join(SEPARATOR), parts }
}

/** The headline the daily letter prints: the Pulse's line without the products with nothing queued, which the Pulse keeps. */
export function letterHeadline(headline: Headline): string {
  return headline.parts
    .filter((part) => !part.text.startsWith(NOTHING_QUEUED))
    .map((part) => part.text)
    .join(SEPARATOR)
}

/** The headline over the database and the horizon's products and the runway read beside it. Read-only SQL. */
export async function readHeadline(
  sql: SQL,
  options: HorizonOptions & { products: HorizonModel['products']; runway: RunwayModel },
): Promise<Headline> {
  const { products, runway } = options
  // without the queue reasons a queued Issue's hold is unknown, and held rows would count as queued work
  const queueRead = options.queue != null
  const projects = await loadProjects(sql)
  const [split, yours, drains] = await Promise.all([
    // work repos count: the figures name nothing of theirs
    readShipSplit(sql, { now: options.now, days: 1, projects }),
    countYours(sql, options.now),
    readDrains(sql, options.now),
  ])
  const planned24 = split.projects.reduce((total, p) => total + p.planned, 0)
  const upkeep24 = split.projects.reduce(
    (total, p) => total + Object.values(p.upkeep).reduce((sum, count) => sum + count, 0),
    0,
  )
  const catalogue = productsOf(options.productsFile, { order: [], of: () => 'Other' }, projects)
  // the whole queue's drain ('') drains every repo
  const drained = (repo: string): boolean => drains.has('') || drains.has(repo)
  const noSupply = queueRead
    ? products
        .filter((p) => p.supply === 0 && p.why !== 'no plan' && !catalogue.reposOf(p.product).every(drained))
        .map((p) => p.product)
        .sort()
    : []
  return headlineOf({
    shipped24: planned24 + upkeep24,
    planned24,
    yours,
    behind: queueRead ? runway.behindYou : { issues: 0, items: 0 },
    runway: queueRead ? runway.all : 'unread',
    noSupply,
  })
}
