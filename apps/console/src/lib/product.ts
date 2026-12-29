import type {
  LibraryModel,
  ProductHeadFacts,
  ProductsLiveModel,
  RepoLive,
  ShippedLine,
  Stopped,
  ThreadListItemView,
  ThreadsView,
} from '@software-factory/contract'
import { distance, productSentence, productSlug, stoppedOf } from '@software-factory/contract'
import { format } from './format.ts'

/** The words and picks of a product's page (`routes/products.$name.tsx`); the reads are `queries/products.ts`. Pure. */

/** The documents the page shows before "All N". */
const DOCUMENTS_SHOWN = 8
/** The seen changes the page shows before "All N". */
export const SHIPS_SHOWN = 4
/** The changes that can start, shown before the rest is a link to the queue. */
export const CAN_START_SHOWN = 5
export const PLANS_SHOWN = 5

/** A product's key: the lower-case form its chats and agents are stored under, and the one address the Console links to. */
export const slugOfProduct = productSlug

/** The key a product's page is at: the server's, else (an older server) its name's slug. */
export const keyOfProduct = (one: { product: string; key?: string | undefined }): string =>
  one.key ?? slugOfProduct(one.product)

/** The product an address names: its key, or its name in any case; undefined when none is. */
export function productAt<T extends { product: string; key?: string | undefined }>(
  products: readonly T[],
  address: string,
): T | undefined {
  const typed = address.toLowerCase()
  return products.find((one) => one.product.toLowerCase() === typed || keyOfProduct(one) === typed)
}

/** The products whose keys are nearest an address that names none, nearest first. */
export function nearestProducts<T extends { product: string; key?: string | undefined }>(
  products: readonly T[],
  address: string,
  count = 5,
): T[] {
  const typed = slugOfProduct(address)
  return products
    .map((one) => ({ one, far: distance(typed, keyOfProduct(one)) }))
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

export { stoppedOf, type Stopped }

export type HeadFacts = ProductHeadFacts

/** The one sentence under the name, said by the server's rule; the day in this page's words. */
export const headSentence = (facts: HeadFacts, now: number): string => productSentence(facts, (at) => sinceDay(at, now))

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

/** What Undo of a repo's switch says, into its product's chat; null where no chat takes it. */
export function goOnFor(repo: string | null, on: ThreadsView['on']): { product: string; text: string } | null {
  const listed = on.find((one) => repo !== null && one.repos.includes(repo))
  return listed ? { product: listed.product, text: `Go on with ${listed.name}: run the queue of ${repo} again.` } : null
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
