import * as z from 'zod'
import { PlanEnd } from './plan-roadmap.ts'
import type { ProjectQueue } from './project-page.ts'
import { RepoLive } from './product-live.ts'
import { CHAT_STATES } from './threads.ts'
import { distance } from './view-spec.ts'
import { NOW_WORDS } from './now.ts'

/**
 * How a product stands: `GET /v1/products` (every product's head, for the table and the rail) and `GET /v1/products/:key`
 * (one product's page), both from one stored board (`apps/server/src/read/product-board.ts`). A product is its key in
 * `config/products.json`; a page's read also takes its name or the name of one of its projects. Work repos are never on either.
 */

const at = z.string().describe('an ISO timestamp')
const count = z.number().int().min(0)
/** The hours a series covers: the running hour and the 23 before it. */
export const PRODUCT_HOURS = 24

export const ProductCounts = z
  .strictObject({
    atWork: count.nullable(),
    proving: count.nullable(),
    queued: count.nullable(),
    canStart: count.nullable(),
    cannotYet: count.nullable(),
    /** closed done or healed in the last 24 hours, as `/v1/now` counts them */
    shipped: count.nullable(),
    /** the same over 7 days, as `/v1/now?window=7d` counts them */
    shippedWeek: count,
    /** of those, what others or the owner can see; absent from an older server */
    seenWeek: count.optional(),
  })
  .meta({ id: 'ProductCounts' })
export type ProductCounts = z.infer<typeof ProductCounts>

const series = z.array(z.number().min(0)).max(PRODUCT_HOURS)

export const ProductPlanRef = z.strictObject({ plan: z.string(), name: z.string() })

export const ProductHead = z
  .strictObject({
    key: z.string(),
    name: z.string(),
    /** he pinned it in the rail */
    pinned: z.boolean().default(false),
    /** how it stands, in one sentence */
    sentence: z.string(),
    /** a fault that still lasts hits one of its repos */
    broken: z.boolean(),
    counts: ProductCounts,
    /** by the hour, oldest first, the last one running: shipped, agents at work (mean) and queued (mean) */
    hours: z.strictObject({ shipped: series, atWork: series, queued: series }),
    lastShippedAt: at.nullable().describe('the newest ship of the last 31 days'),
    lastAgentEndedAt: at
      .nullable()
      .default(null)
      .describe('when the last agent on one of its repos stopped, in the last 31 days'),
    /** how long its filed work keeps agents busy at the recent pace; null: no pace to say it by */
    lastsHours: count.nullable(),
    /** matters that wait for the owner */
    his: count,
    chats: z.strictObject({ open: count, new: count }),
    /** documents he has not opened, or that changed since he did */
    newDocuments: count,
    faults: count,
    /** what the newest full hygiene sweeps of its repos found and still have to be tidied up */
    findings: count,
    openPlans: count,
    /** the first plan that has not started, else the first one for later */
    nextPlan: ProductPlanRef.nullable(),
    /** its repos by project name */
    repos: z.array(z.string()),
  })
  .meta({ id: 'ProductHead' })
export type ProductHead = z.infer<typeof ProductHead>

export const ProductPlan = z.strictObject({
  plan: z.string(),
  name: z.string(),
  built: count,
  total: count,
  /** where it stands, in one sentence */
  standing: z.string(),
  end: PlanEnd,
  /** what comes next, in one short line */
  next: z.string(),
})
export type ProductPlan = z.infer<typeof ProductPlan>

export const ProductShip = z.strictObject({
  issue: z.string(),
  title: z.string(),
  short: z.string(),
  /** what there is now, in the ship's sentence; empty where it said none */
  line: z.string(),
  at,
  /** the repo it is in */
  repo: z.string(),
  /** a picture of it is kept (`GET /v1/issues/:id/picture`) */
  picture: z.boolean(),
  look: z.string().nullable(),
})
export type ProductShip = z.infer<typeof ProductShip>

export const ProductPinAnswer = z.strictObject({ key: z.string(), pinned: z.boolean() })

export const ProductChat = z.strictObject({
  thread: z.number().int(),
  title: z.string(),
  state: z.enum(CHAT_STATES),
  sentence: z.string(),
  new: z.boolean(),
  since: at,
})

export const ProductDocument = z.strictObject({
  id: z.string(),
  title: z.string(),
  mark: z.enum(['new', 'changed']),
  at,
})

export const ProductFault = z.strictObject({
  id: z.string(),
  /** one sentence */
  what: z.string(),
  since: at,
  /** the Issue on it; null: nobody is */
  issue: z.number().int().nullable(),
})

/** A matter that waits for the owner. */
export const ProductMatter = z.strictObject({ id: z.string(), act: z.string(), minutes: count.nullable() })

/** One repo's part of a product: what is live and what its checks found. */
export const ProductPart = z.strictObject({
  repo: z.string(),
  live: RepoLive,
  health: z.strictObject({
    findings: count,
    /** probes of the newest full sweep that could not run */
    notRun: count,
    incidents: count,
    regression: z.boolean(),
  }),
})
export type ProductPart = z.infer<typeof ProductPart>

/** The lists a page holds; each is cut to its length, its count stands in the head. */
export const PRODUCT_LIST = 8

export const ProductModel = ProductHead.extend({
  at,
  /** when the first hour of `hours` began */
  from: at,
  plans: z.array(ProductPlan),
  cameOut: z.array(ProductShip).max(PRODUCT_LIST),
  chatList: z.array(ProductChat).max(PRODUCT_LIST),
  documents: z.array(ProductDocument).max(PRODUCT_LIST),
  faultList: z.array(ProductFault).max(PRODUCT_LIST),
  matters: z.array(ProductMatter).max(PRODUCT_LIST),
  parts: z.array(ProductPart),
}).meta({ id: 'ProductModel' })
export type ProductModel = z.infer<typeof ProductModel>

export const ProductsModel = z
  .strictObject({
    at,
    from: at,
    /** by name */
    products: z.array(ProductHead),
  })
  .meta({ id: 'ProductsModel' })
export type ProductsModel = z.infer<typeof ProductsModel>

/** The stored board: every product's page. */
export const ProductBoard = z.strictObject({ at, from: at, products: z.array(ProductModel) })
export type ProductBoard = z.infer<typeof ProductBoard>

/** A product's key where the products file gives it none: its name's letters and digits, a dash for any other character. */
export const productSlug = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '-')

/** The keys nearest a typed one, nearest first. */
export const nearestKeys = (keys: readonly string[], typed: string, max = 5): string[] => {
  const wanted = typed.toLowerCase()
  return keys
    .map((key) => ({ key, far: distance(wanted, key) }))
    .toSorted((a, b) => a.far - b.far || a.key.localeCompare(b.key))
    .slice(0, max)
    .map((one) => one.key)
}

/** How the repos' queues stand: `all`: every one is stopped; `whole`: the factory's own switch holds them. */
export interface Stopped {
  repos: readonly string[]
  running: readonly string[]
  all: boolean
  whole: boolean
}

export function stoppedOf(repos: readonly string[], queues: ReadonlyMap<string, ProjectQueue>): Stopped {
  const drained = repos.filter((repo) => queues.get(repo)?.state === 'drain' && !queues.get(repo)?.whole)
  const whole = repos.some((repo) => queues.get(repo)?.state === 'drain' && queues.get(repo)?.whole)
  return {
    repos: drained,
    running: repos.filter((repo) => !drained.includes(repo)),
    all: repos.length > 0 && drained.length === repos.length,
    whole,
  }
}

export interface ProductHeadFacts {
  broken: boolean
  stopped: Pick<Stopped, 'all' | 'whole'>
  /** null: not read */
  atWork: number | null
  queued: number | null
  /** the limit of this minute where it is one of this product's repos */
  limit: string | null
  /** the reason most of its queued changes share */
  own: string | null
  /** the mean minutes a change of it stands in the merge line, of the last 7 days */
  mergeMinutes: number | null
  /** when its newest change shipped; null: none in the month read; undefined: not read */
  lastShip: string | null | undefined
}

const capital = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`
const plural = (n: number, word: string): string => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** The one sentence under the name: its fault, else what moves and what holds it, else since when it is quiet. */
export function productSentence(facts: ProductHeadFacts, day: (at: string) => string): string {
  const { atWork, queued, limit, own } = facts
  if (facts.broken) return 'Something is broken here now.'
  if (atWork === null || queued === null) return 'What moves here was not read.'
  const stopped = facts.stopped.whole
    ? 'Work is stopped for the whole factory.'
    : facts.stopped.all
      ? 'Work is stopped here.'
      : null
  if (atWork > 0) {
    const merge =
      facts.mergeMinutes === null || !limit?.includes('merge line')
        ? ''
        : `, about ${plural(Math.max(1, Math.round(facts.mergeMinutes)), 'minute')} each`
    const held = limit ? ` ${capital(limit)} holds it back${merge}.` : ''
    return `${plural(atWork, 'agent')} at work.${stopped ? ` ${stopped}` : held}`
  }
  if (stopped) return queued > 0 ? `${stopped} ${plural(queued, 'change')} queued.` : stopped
  if (queued > 0)
    return `Nothing ${NOW_WORDS.atWork.word}. ${plural(queued, 'change')} ${NOW_WORDS.queued.word}${own ? `, mostly because of: ${own}` : ''}.`
  if (facts.lastShip === undefined) return 'Quiet now.'
  if (facts.lastShip === null) return 'Quiet for more than a month.'
  return `Quiet since ${day(facts.lastShip)}.`
}
