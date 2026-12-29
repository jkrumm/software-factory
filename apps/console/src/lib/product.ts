import type {
  LibraryModel,
  ProductCounts,
  ProductModel,
  ProductShip,
  ProjectIndexRow,
  ProductsLiveModel,
  RepoLive,
  Stopped,
  ThreadListItemView,
  ThreadsView,
} from '@software-factory/contract'
import { distance, NOW_WORDS, productSlug, stoppedOf } from '@software-factory/contract'
import { format } from './format.ts'
import { projectSwitchWords } from './project.ts'

/** The words and picks of a product's page (`routes/products.$name.tsx`); the reads are `queries/products.ts`. Pure. */

/** The documents the page shows before "All N". */
const DOCUMENTS_SHOWN = 8
/** The seen changes the page shows before "All N". */
const SHIPS_SHOWN = 4
/** The open plans the page draws before "All N". */
export const PLANS_SHOWN = 8

/** Each stopped repo of the product in words; the factory's own switch once, without a repo's name. */
export function stoppedFacts(
  repos: readonly string[],
  index: { projects: readonly Pick<ProjectIndexRow, 'name' | 'queue'>[] | undefined; isError: boolean },
): string[] {
  const { projects, isError } = index
  // no projects is no answer yet, never "nothing is stopped"
  if (projects === undefined)
    return [isError ? 'Stop state not read. Reload the page to try again.' : 'Reading whether work is stopped']
  const facts = projects.flatMap((project) => {
    const words = repos.includes(project.name) ? projectSwitchWords(project.queue) : null
    return words === null ? [] : [project.queue.whole ? words : `${project.name}: ${words}`]
  })
  return [...new Set(facts)]
}
const HOUR_MS = 3_600_000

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

export { stoppedOf, type Stopped }

/** The line under the sentence: what shipped in a day and what is queued. A part the server did not read says so. */
export function headFacts({ shipped, queued, canStart, cannotYet }: ProductCounts): string[] {
  const split = [
    canStart ? `${canStart} ${NOW_WORDS.canStart.word}` : null,
    cannotYet ? `${cannotYet} ${NOW_WORDS.cannotYet.word}` : null,
  ].filter((part) => part !== null)
  return [
    shipped === null ? 'What shipped was not read' : `${format.number(shipped)} shipped in 24 hours`,
    queued === null
      ? 'What is queued was not read'
      : queued === 0
        ? 'Nothing is queued'
        : split.length > 0
          ? `${format.number(queued)} ${NOW_WORDS.queued.word}: ${split.join(', ')}`
          : `${format.number(queued)} ${NOW_WORDS.queued.word}`,
  ]
}

/** The hours of the 24-hour series, one point each: the last one still runs and ends at `at`. */
export function productPoints({ from, at, hours }: Pick<ProductModel, 'from' | 'at' | 'hours'>) {
  const start = Date.parse(from)
  return hours.shipped.map((shipped, i) => ({
    from: new Date(start + i * HOUR_MS),
    to: new Date(Math.min(start + (i + 1) * HOUR_MS, Math.max(Date.parse(at), start + i * HOUR_MS + 1))),
    shipped,
    atWork: hours.atWork[i] ?? 0,
    queued: hours.queued[i] ?? 0,
  }))
}

/** The changes drawn as pictures, newest first as the read orders them; without one picture, the newest as rows. */
export function cameOutShown(lines: readonly ProductShip[]): { pictures: ProductShip[]; rows: ProductShip[] } {
  const pictures = lines.filter((line) => line.picture).slice(0, SHIPS_SHOWN)
  return { pictures, rows: pictures.length > 0 ? [] : lines.slice(0, SHIPS_SHOWN) }
}

export function behindWords({ known, behind, bumps, problem }: RepoLive): string {
  if (!known || behind === null) return `Not known: ${problem ?? 'not checked yet'}.`
  const libraries = bumps ? plural(bumps, 'library update') : ''
  if (behind === 0) return libraries ? `Only ${libraries} wait behind it.` : 'Nothing waits behind it.'
  const also = libraries ? `, and ${libraries}` : ''
  return `${plural(behind, 'change')} ${behind === 1 ? 'stands' : 'stand'} behind it${also}.`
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
