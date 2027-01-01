import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { newProductKey } from '@software-factory/contract'
import { isTalk, SEVERAL_PRODUCTS } from './chats-page.ts'

/**
 * The chats of the rail (`docs/design/chat-rail.md`): "Just talk" with at most five talks (`isTalk`) and every one
 * not yet put away, then
 * each product with an agent at work in the last six hours, an open chat or a pin, under it its listed chats, and
 * "Several products" for the chats over several; the groups with a listed chat first, then the others, each alphabetical. A chat is listed while it asks, is stuck, works, waits, is new or pinned, is on screen, or he wrote in it or
 * opened it within a day. One that ended by itself stays until he puts it away. What was listed stays until he changes the page. Order and choice only: the shell turns a row
 * into its link, its words and its acts.
 */
export const TALK_CHATS = 5
/** The group of the chats over several products; no product key holds a space. */
export const SEVERAL = 'several products'
const CHAT_RECENT_MS = 24 * 3_600_000
const PRODUCT_RECENT_MS = 6 * 3_600_000

export interface RailInput {
  threads: ThreadsView['threads']
  /** how many talks the page of "Just talk" lists, ones this list does not hold too */
  talks: number
  on: ThreadsView['on']
  /** every product the factory has, as `GET /v1/products` heads it */
  products: readonly {
    key: string
    name: string
    pinned: boolean
    broken: boolean
    /** agents at work; null: not read */
    atWork: number | null
    lastAgentEndedAt: string | null
  }[]
  /** the chat on screen: it keeps its row */
  current: number | null
  now: number
  /** what was listed since he came to this page: it stays */
  kept: RailListed
}

export interface RailListed {
  chats: ReadonlySet<number>
  products: ReadonlySet<string>
}

export const NOTHING_LISTED: RailListed = { chats: new Set(), products: new Set() }

export interface RailProduct {
  id: string
  head: { name: string; key: string | null; sign: 'broken' | 'new' | undefined; work: number }
  chats: readonly ThreadListItemView[]
}

export interface RailList {
  /** the talks that have a row */
  talk: readonly ThreadListItemView[]
  /** the talks of the page of "Just talk" that have no row */
  earlier: number
  products: readonly RailProduct[]
  /** what this list holds, to keep it until he changes the page */
  listed: RailListed
}

const recent = (at: string | null, now: number, within: number): boolean => at !== null && now - Date.parse(at) < within

const wants = (chat: ThreadListItemView): boolean => chat.state === 'asks' || chat.state === 'stuck' || chat.new

const live = (chat: ThreadListItemView): boolean => chat.state === 'works' || chat.state === 'waits'

/** The chats the rail lists on a page he has just come to, in the order given: what "Goes on" picks from. */
export function railChats(
  { threads, on }: Pick<ThreadsView, 'threads' | 'on'>,
  now: number,
): readonly ThreadListItemView[] {
  const { listed } = railList({ threads, on, talks: 0, products: [], current: null, now, kept: NOTHING_LISTED })
  return threads.filter((chat) => listed.chats.has(chat.thread))
}

export function railList({ threads, talks, on, products, current, now, kept }: RailInput): RailList {
  // what he put away after it ended is gone at once; what ended by itself stays until he does
  const listed = (chat: ThreadListItemView): boolean =>
    !(chat.state === 'ended' && chat.putAway) &&
    (chat.held ||
      wants(chat) ||
      live(chat) ||
      chat.pinned ||
      chat.thread === current ||
      kept.chats.has(chat.thread) ||
      recent(chat.hisAt, now, CHAT_RECENT_MS) ||
      recent(chat.openedAt, now, CHAT_RECENT_MS))

  const names = new Map<string, string>()
  for (const one of products) names.set(one.key, one.name)
  for (const one of on) if (!names.has(one.product)) names.set(one.product, one.name)

  interface Group {
    id: string
    name: string
    key: string | null
    chats: ThreadListItemView[]
    work: number
    open: boolean
    broken: boolean
  }
  const groups = new Map<string, Group>()
  const group = (id: string, name: string, key: string | null): Group => {
    let found = groups.get(id)
    if (!found) {
      found = { id, name, key, chats: [], work: 0, open: false, broken: false }
      groups.set(id, found)
    }
    return found
  }

  const loose: ThreadListItemView[] = []
  for (const chat of threads) {
    const open = chat.state !== 'ended'
    if (!open && !listed(chat)) continue
    if (isTalk(chat)) {
      loose.push(chat)
      continue
    }
    const found =
      chat.product !== null
        ? group(chat.product, names.get(chat.product) ?? chat.product, chat.product)
        : chat.newProduct !== null
          ? group(`new:${newProductKey(chat.newProduct)}`, chat.newProduct, null)
          : group(SEVERAL, SEVERAL_PRODUCTS, null)
    found.open ||= open
    if (listed(chat)) found.chats.push(chat)
  }
  for (const one of products) {
    const work = one.atWork ?? 0
    const stays =
      work > 0 || one.pinned || recent(one.lastAgentEndedAt, now, PRODUCT_RECENT_MS) || kept.products.has(one.key)
    if (!stays && !groups.has(one.key)) continue
    const found = group(one.key, one.name, one.key)
    found.work = work
    found.open ||= stays
    found.broken = one.broken
  }

  // five talks, plus the ones not put away: what is on screen or was listed stays, then what wants him, then the newest of his
  const stayed = (chat: ThreadListItemView) => chat.thread === current || kept.chats.has(chat.thread)
  const touched = (chat: ThreadListItemView) =>
    Math.max(...[chat.since, chat.hisAt, chat.openedAt].map((at) => (at === null ? 0 : Date.parse(at))))
  const rank = (chat: ThreadListItemView) => (stayed(chat) ? 0 : wants(chat) ? 1 : live(chat) ? 2 : 3)
  const ranked = loose.filter(listed).toSorted((a, b) => rank(a) - rank(b) || touched(b) - touched(a))
  const taken = new Set(
    ranked.filter((chat, i) => i < TALK_CHATS || stayed(chat) || chat.held).map((chat) => chat.thread),
  )
  const talk = loose.filter((chat) => taken.has(chat.thread))
  const earlier = Math.max(0, talks - talk.length)

  const shown = [...groups.values()]
    .filter((one) => one.work > 0 || one.open || one.chats.length > 0)
    // a product with no listed chat is a head alone: those stand last, so the chats stay high in the rail
    .toSorted((a, b) => Number(a.chats.length === 0) - Number(b.chats.length === 0) || a.name.localeCompare(b.name))
  return {
    talk,
    earlier,
    products: shown.map((one) => {
      const fresh = one.chats.some(wants)
      return {
        id: one.id,
        head: {
          name: one.name,
          key: one.key,
          sign: one.broken ? ('broken' as const) : fresh ? ('new' as const) : undefined,
          work: one.work,
        },
        chats: one.chats,
      }
    }),
    listed: {
      chats: new Set([...talk, ...shown.flatMap((one) => one.chats)].map((chat) => chat.thread)),
      products: new Set(shown.map((one) => one.id)),
    },
  }
}
