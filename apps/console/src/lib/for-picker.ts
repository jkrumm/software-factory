import type { NowModel, ThreadsView } from '@software-factory/contract'

// What the "For" picker lists, as pure functions: the groups, the search over them and the words of state.

export type ForProduct = ThreadsView['on'][number]

export interface ForGroup {
  label: string
  products: ForProduct[]
}

const USED_LAST = 'Used last'
const USED_MAX = 4

/** The products of the newest chats first, then none twice: at most four. */
export function usedLast(chats: ThreadsView['threads'], on: readonly ForProduct[]): ForProduct[] {
  const slugs = chats
    .toSorted((a, b) => b.madeAt.localeCompare(a.madeAt))
    .flatMap((chat) => (chat.product === null ? [] : [chat.product]))
  return [...new Set(slugs)].flatMap((slug) => on.find((one) => one.product === slug) ?? []).slice(0, USED_MAX)
}

const matches = (one: ForProduct, query: string): boolean =>
  [one.name, ...one.repos].some((word) => word.toLowerCase().includes(query))

/**
 * The groups as listed: used last, then `on`'s own groups in the order it came. With a query only what its name or a
 * repo of it holds, and no "Used last": each product once.
 */
export function forGroups(on: readonly ForProduct[], used: readonly ForProduct[], query: string): ForGroup[] {
  const wanted = query.trim().toLowerCase()
  const own = [...Map.groupBy(on, (one) => one.group)].map(([label, products]) => ({
    label,
    products: products.filter((one) => matches(one, wanted)),
  }))
  const all = wanted === '' ? [{ label: USED_LAST, products: [...used] }, ...own] : own
  return all.filter((group) => group.products.length > 0)
}

/** One small word of a product's state; null: not read. */
export function stateOf(
  name: string,
  rows: NowModel['products'] | undefined,
): { words: string; atWork: boolean } | null {
  const row = rows?.find((one) => one.product === name)
  if (!row || row.atWork === null || row.queued === null) return null
  if (row.atWork > 0) return { words: `${row.atWork} at work`, atWork: true }
  return { words: row.queued > 0 ? `${row.queued} not started` : 'quiet', atWork: false }
}

/** What the button says for a choice: one name, "Argo and 2 more", or that it is over several. */
export function forWords(chosen: readonly string[], on: readonly ForProduct[]): string {
  const [first, ...rest] = chosen.map((slug) => on.find((one) => one.product === slug)?.name ?? slug)
  if (first === undefined) return 'Several products'
  return rest.length === 0 ? first : `${first} and ${rest.length} more`
}

/** The product a page he came from shows, by the repo it is about. */
export const productOfRepo = (repo: string | null | undefined, on: readonly ForProduct[]): string | null =>
  on.find((one) => repo !== null && repo !== undefined && one.repos.includes(repo))?.product ?? null
