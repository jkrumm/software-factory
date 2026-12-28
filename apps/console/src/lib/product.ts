import type {
  LibraryModel,
  ProductsLiveModel,
  ProjectQueue,
  RepoLive,
  ShippedLine,
  ThreadListItemView,
  ThreadsView,
} from '@software-factory/contract'
import { distance } from '@software-factory/contract'
import { format } from './format.ts'

/** The words and picks of a product's page (`routes/products.$name.tsx`); the reads are `queries/products.ts`. Pure. */

/** The documents the page shows before "All N". */
const DOCUMENTS_SHOWN = 8
/** The seen changes the page shows before "All N". */
export const SHIPS_SHOWN = 4
/** The changes that can start, shown before the rest is a link to the queue. */
export const CAN_START_SHOWN = 5
export const PLANS_SHOWN = 5

/** The server's slug of a product (`productSlug` of `domains/threads`): what a chat of it is stored under. */
/** A product's key: the lower-case form its chats and agents are stored under, and the one address the Console links to. */
export const slugOfProduct = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '-')

/** The product an address names: its key, or its name in any case; undefined when none is. */
export function productAt<T extends { product: string }>(products: readonly T[], address: string): T | undefined {
  const typed = address.toLowerCase()
  return products.find((one) => one.product.toLowerCase() === typed || slugOfProduct(one.product) === typed)
}

/** The products whose keys are nearest an address that names none, nearest first. */
export function nearestProducts<T extends { product: string }>(
  products: readonly T[],
  address: string,
  count = 5,
): T[] {
  const typed = slugOfProduct(address)
  return products
    .map((one) => ({ one, far: distance(typed, slugOfProduct(one.product)) }))
    .toSorted((a, b) => a.far - b.far || a.one.product.localeCompare(b.one.product))
    .slice(0, count)
    .map((entry) => entry.one)
}

/** The product a repo is one of; null: none the read lists, which is a work repo or an unknown one. */
export const productOfRepo = (model: ProductsLiveModel, repo: string): string | null =>
  model.products.find((product) => product.repos.some((one) => one.repo === repo))?.product ?? null

const plural = (n: number, word: string): string => `${format.number(n)} ${word}${n === 1 ? '' : 's'}`

/** A day as the head says it: a weekday within a week, else the date. */
const sinceDay = (at: string, now: number): string =>
  now - Date.parse(at) < 6 * 86_400_000
    ? format.date(Date.parse(at), 'weekday', { weekday: 'long' })
    : format.date(Date.parse(at), 'day')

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

export interface HeadFacts {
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

/** The one sentence under the name: its fault, else what moves and what holds it, else since when it is quiet. */
export function headSentence(facts: HeadFacts, now: number): string {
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
  if (stopped) return queued > 0 ? `${stopped} ${plural(queued, 'change')} not started.` : stopped
  if (queued > 0)
    return `Nothing at work. ${plural(queued, 'change')} not started${own ? `, mostly held by: ${own}` : ''}.`
  if (facts.lastShip === undefined) return 'Quiet now.'
  if (facts.lastShip === null) return 'Quiet for more than a month.'
  return `Quiet since ${sinceDay(facts.lastShip, now)}.`
}

/** What stands behind the live change, in words; a read that does not know says why. */
export function behindWords({ known, behind, bumps, problem }: RepoLive): string {
  if (!known || behind === null) return `Not known: ${problem ?? 'not checked yet'}.`
  const libraries = bumps ? plural(bumps, 'library update') : ''
  if (behind === 0) return libraries ? `Only ${libraries} wait behind it.` : 'Nothing waits behind it.'
  const also = libraries ? `, and ${libraries}` : ''
  return `${plural(behind, 'change')} ${behind === 1 ? 'stands' : 'stand'} behind it${also}.`
}

/** The changes a person can see, those with a picture first, then the newest. */
export function seenLines(lines: readonly ShippedLine[]): ShippedLine[] {
  return lines
    .filter((line) => line.seenBy === 'others' || line.seenBy === 'him' || line.seenBy === 'library')
    .toSorted((a, b) => Number(b.picture) - Number(a.picture) || Date.parse(b.at) - Date.parse(a.at))
}

/** The slug a product's chats stand under, and whether a chat may be started for it now. */
export function chatTargetOf(on: ThreadsView['on'], product: string): { slug: string; on: boolean } {
  const listed = on.find((one) => one.name === product)
  return { slug: listed?.product ?? slugOfProduct(product), on: listed !== undefined }
}

/** A product's chats in the read's order: the open ones, and the ended ones. The standing chat is in neither. */
export function productChats(
  threads: readonly ThreadListItemView[],
  slug: string,
): { open: ThreadListItemView[]; ended: ThreadListItemView[] } {
  const mine = threads.filter((chat) => !chat.standing && chat.product === slug)
  return { open: mine.filter((chat) => chat.state !== 'ended'), ended: mine.filter((chat) => chat.state === 'ended') }
}

/** The current documents by plan, cut at `DOCUMENTS_SHOWN`, and how many the library holds of the product. */
export function productDocuments(model: Pick<LibraryModel, 'current' | 'past'>) {
  let left = DOCUMENTS_SHOWN
  const groups = model.current.flatMap((group) => {
    const documents = group.documents.slice(0, Math.max(0, left))
    left -= documents.length
    return documents.length === 0 ? [] : [{ group, documents }]
  })
  const total = model.current.reduce((sum, group) => sum + group.documents.length, model.past.count)
  return { groups, total }
}

const commands = (repos: readonly string[], tail: string): string =>
  repos.map((repo) => `factory queue set ${tail.replace('REPO', repo)}`).join(' && ')

/** "Stop all work here" and "Go on": the sentence said into its chat, and the command where no chat takes it. */
export function switchActs(product: string, { repos, running, whole }: Stopped) {
  // the factory's own switch is not turned from a product's page
  if (whole) return []
  return [
    ...(running.length > 0
      ? [
          {
            label: 'Stop all work here',
            text: `Stop all work on ${product}: pause the queue of ${running.join(', ')}.`,
            command: commands(running, 'drain --project REPO --paused'),
          },
        ]
      : []),
    ...(repos.length > 0
      ? [
          {
            label: 'Go on',
            text: `Go on with ${product}: run the queue of ${repos.join(', ')} again.`,
            command: commands(repos, 'run --project REPO'),
          },
        ]
      : []),
  ]
}
