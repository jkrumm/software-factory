import type { FoldedMember } from '@software-factory/contract'
import { bumpOf } from '../kernel/bump-title.ts'

/** The same dependency and version over several changes is one entry, in "Look at" and in "shipped" alike. */

/** `basalt-ui 3.69.0`; null: not a bump, or one that names no version. */
export function bumpKey(title: string): string | null {
  const bump = bumpOf(title)
  return bump?.version ? `${bump.pkg} ${bump.version}` : null
}

/**
 * The items with equal bumps as one group, newest first: `stands` is the newest with a picture, else the newest, and
 * `title` is null for an item that stands for itself alone.
 */
export function foldBumps<T>(
  items: readonly T[],
  of: {
    /** the bump it is; null: none, so it stands alone */
    key: (item: T) => string | null
    id: (item: T) => string
    at: (item: T) => number
    product: (item: T) => string | null
    pictured: (item: T) => boolean
  },
): { stands: T; newest: T; members: T[]; title: string | null }[] {
  const groups = Map.groupBy(items, (item) => of.key(item) ?? of.id(item))
  return [...groups].flatMap(([key, group]) => {
    const members = group.toSorted((a, b) => of.at(b) - of.at(a) || of.id(a).localeCompare(of.id(b)))
    const [newest] = members
    if (newest === undefined) return []
    const stands = members.find((item) => of.pictured(item)) ?? newest
    const products = members.map((item) => ({ product: of.product(item) }))
    return [{ stands, newest, members, title: members.length > 1 ? foldTitle(key, products) : null }]
  })
}

/** "basalt-ui 3.69.0 in 11 products"; several changes of one product are counted as changes. */
function foldTitle(key: string, members: readonly Pick<FoldedMember, 'product'>[]): string {
  const products = new Set(members.map((member) => member.product)).size
  return products > 1 ? `${key} in ${products} products` : `${key}, ${members.length} changes`
}

/** A line that only says the title again says nothing. */
export const lineBeside = (line: string | null | undefined, title: string): string =>
  line && line !== title ? line : ''
