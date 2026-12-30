import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { newProductKey } from '@software-factory/contract'

/**
 * The products of the rail (`docs/design/clear.md`, "The frame"): "Just talk" first, then, alphabetical, each product with
 * an agent at work, an open chat or a pin, under it its chats that are new, at work or pinned, fifteen in the whole rail.
 * The rest of a product is a number that opens it. Words and order only: the shell turns a row into its link and acts.
 */
export const RAIL_CHATS = 15

export interface RailInput {
  threads: ThreadsView['threads']
  on: ThreadsView['on']
  /** every product the factory has, as `GET /v1/products` heads it */
  products: readonly {
    key: string
    name: string
    pinned: boolean
    broken: boolean
    /** agents at work; null: not read */
    atWork: number | null
  }[]
  /** the chat on screen: it keeps its row */
  current: number | null
}

export interface RailProduct {
  id: string
  head: { name: string; key: string | null; sign: 'broken' | 'new' | undefined; work: number }
  chats: readonly ThreadListItemView[]
  /** open chats of the product that the cap cut off */
  more: number
}

export interface RailList {
  /** the standing chat, then the chats over no product that are new, at work or pinned */
  talk: readonly ThreadListItemView[]
  products: readonly RailProduct[]
  /** the chats of no product that the cap cut off */
  talkMore: number
}

const wanted = (chat: ThreadListItemView): boolean =>
  chat.new || chat.pinned || chat.state === 'works' || chat.state === 'asks' || chat.state === 'stuck'

export function railList({ threads, on, products, current }: RailInput): RailList {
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

  const talk: ThreadListItemView[] = []
  for (const chat of threads) {
    if (chat.standing) continue
    // an ended chat stands only while it holds something new for him, or he pinned it
    if (chat.state === 'ended' && !chat.pinned && !chat.new && chat.thread !== current) continue
    if (chat.product === null && chat.newProduct === null) {
      if (wanted(chat) || chat.thread === current) talk.push(chat)
      continue
    }
    const found =
      chat.product === null
        ? group(`new:${newProductKey(chat.newProduct ?? '')}`, chat.newProduct ?? '', null)
        : group(chat.product, names.get(chat.product) ?? chat.product, chat.product)
    found.open ||= true
    if (wanted(chat) || chat.thread === current) found.chats.push(chat)
  }
  for (const one of products) {
    const work = one.atWork ?? 0
    // an agent at work or a pin lists a product, and a broken one is told apart where it is listed anyway
    if (work === 0 && !one.pinned && !groups.has(one.key)) continue
    const found = group(one.key, one.name, one.key)
    found.work = work
    found.open ||= one.pinned
    found.broken = one.broken
  }

  let room = RAIL_CHATS
  const cap = (chats: readonly ThreadListItemView[]) => {
    const taken = chats.filter((chat) => {
      // the chat on screen is listed whether or not the others left room
      if (chat.thread === current) return true
      if (room === 0) return false
      room -= 1
      return true
    })
    return { taken, cut: chats.length - taken.length }
  }
  const standing = threads.filter((chat) => chat.standing)
  const loose = cap(talk)
  return {
    talk: [...standing, ...loose.taken],
    talkMore: loose.cut,
    products: [...groups.values()]
      .filter((one) => one.work > 0 || one.open || one.chats.length > 0)
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((one) => {
        const { taken, cut } = cap(one.chats)
        const fresh = one.chats.some((chat) => chat.new || chat.state === 'asks' || chat.state === 'stuck')
        return {
          id: one.id,
          head: {
            name: one.name,
            key: one.key,
            sign: one.broken ? ('broken' as const) : fresh ? ('new' as const) : undefined,
            work: one.work,
          },
          chats: taken,
          more: cut,
        }
      }),
  }
}
