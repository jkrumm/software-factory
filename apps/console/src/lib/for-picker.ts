import {
  type NowModel,
  newProductKey,
  THREAD_NEW_PRODUCT,
  type ThreadsView,
  NOW_WORDS,
} from '@software-factory/contract'

// What the "For" picker lists, as pure functions: the groups, the search over them and the words of state.

export type ForProduct = ThreadsView['on'][number]

export interface ForGroup {
  label: string
  products: ForProduct[]
}

export const JUST_TALK = 'Just talk'
/** The first row of the list: a chat about no product. No slug holds a colon. */
export const TALK = 'talk:'

const USED_LAST = 'Used last'
const NEW_FROM_YOU = 'New from you'
const NEW_PRODUCT = 'New product'

/** A choice of a product that does not exist yet; no slug holds a colon. */
const NEW = 'new:'

export const newChoice = (name: string): string => `${NEW}${name}`

/** The name in a choice of a new product (empty in the row that asks for one); null for a product's slug. */
export const newNameOf = (choice: string): string | null => (choice.startsWith(NEW) ? choice.slice(NEW.length) : null)

const asNew = (name: string, group: string, shown: string = name): ForProduct => ({
  product: newChoice(name),
  name: shown,
  group,
  repos: [],
})

/** The products of his newest chats, as the list names them, that may still be chosen. */
export const usedLast = (used: ThreadsView['used'], on: readonly ForProduct[]): ForProduct[] =>
  used.flatMap((slug) => on.find((one) => one.product === slug) ?? [])

/** Holds the query as typed, or as the server would compare a name: "planning_poker" finds "Planning Poker". */
const matches = (one: ForProduct, query: string): boolean => {
  const key = newProductKey(query)
  return [one.name, ...one.repos].some(
    (word) => word.toLowerCase().includes(query) || (key !== '' && newProductKey(word).includes(key)),
  )
}

/** The last group: a name no product has begins a new one, and with no name yet the row asks for it. */
function newGroup(on: readonly ForProduct[], fresh: readonly string[], query: string): ForGroup[] {
  const name = query.trim()
  const key = newProductKey(name)
  const taken = [...on.flatMap((one) => [one.name, one.product, ...one.repos]), ...fresh].some(
    (word) => newProductKey(word) === key,
  )
  if (name !== '' && (taken || !THREAD_NEW_PRODUCT.test(name))) return []
  const shown = name === '' ? 'A new product…' : `New: ${name}`
  return [{ label: NEW_PRODUCT, products: [asNew(name, NEW_PRODUCT, shown)] }]
}

/**
 * The groups as listed: "Just talk", used last, the new products of open chats, `on`'s own groups in the order it came, and last
 * the row for a new one. With a query only what its name or a repo of it holds, and no "Used last": each product once.
 */
export function forGroups(
  on: readonly ForProduct[],
  used: readonly ForProduct[],
  query: string,
  fresh: readonly string[] = [],
): ForGroup[] {
  const wanted = query.trim().toLowerCase()
  const own = [...Map.groupBy(on, (one) => one.group)].map(([label, products]) => ({ label, products }))
  const begun = { label: NEW_FROM_YOU, products: fresh.map((name) => asNew(name, NEW_FROM_YOU)) }
  const searched = [begun, ...own].map(({ label, products }) => ({
    label,
    products: products.filter((one) => matches(one, wanted)),
  }))
  const all = wanted === '' ? [{ label: USED_LAST, products: [...used] }, ...searched] : searched
  const talk: ForGroup[] = JUST_TALK.toLowerCase().includes(wanted)
    ? [{ label: '', products: [{ product: TALK, name: JUST_TALK, group: '', repos: [] }] }]
    : []
  return [...talk, ...all.filter((group) => group.products.length > 0), ...newGroup(on, fresh, query)]
}

/** One small word of a product's state; null: not read. */
export function stateOf(
  name: string,
  rows: NowModel['products'] | undefined,
): { words: string; atWork: boolean } | null {
  const row = rows?.find((one) => one.product === name)
  if (!row || row.atWork === null || row.queued === null) return null
  if (row.atWork > 0) return { words: `${row.atWork} ${NOW_WORDS.atWork.word}`, atWork: true }
  return { words: row.queued > 0 ? `${row.queued} ${NOW_WORDS.queued.word}` : 'quiet', atWork: false }
}

/** What the button says for a choice: its names ("Argo, Factory"), past three "Argo, Factory and 2 more". */
export function forWords(chosen: readonly string[], on: readonly ForProduct[]): string {
  const names = chosen.map((slug) => {
    const name = newNameOf(slug)
    return name === null ? (on.find((one) => one.product === slug)?.name ?? slug) : `New: ${name}`
  })
  if (names.length === 0) return JUST_TALK
  return names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
}

/** The product a page he came from shows, by the repo it is about. */
export const productOfRepo = (repo: string | null | undefined, on: readonly ForProduct[]): string | null =>
  on.find((one) => repo !== null && repo !== undefined && one.repos.includes(repo))?.product ?? null

/** The product with chats a page or a thing names by its key, a repo of it or its name; null: none has chats. */
export const productNamed = (named: string | null | undefined, on: readonly ForProduct[]): string | null =>
  on.find((one) => one.product === named)?.product ??
  productOfRepo(named, on) ??
  on.find((one) => one.name === named)?.product ??
  null
