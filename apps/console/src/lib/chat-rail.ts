import { newProductKey, type ThreadListItemView, type ThreadsView } from '@software-factory/contract'
import { format } from './format.ts'

/** One product's part of the list of chats: the rows that stand, and the ones behind its number. */
export interface RailGroup {
  /** its own among the groups */
  key: string
  /** the product's slug; null: a new product, or the chats over several products */
  product: string | null
  name: string
  /** a product that has no repo yet: it has a name and no page */
  fresh: boolean
  /** chat numbers, in the order the read gives */
  shown: readonly number[]
  quiet: readonly number[]
}

const SEVERAL = 'Several products'

/**
 * The products in the order of the read (those over several products last), each with its `shown` chats and the open
 * ones behind its number. A product with no open or shown chat has no group.
 */
export function railGroups(
  { threads, on }: Pick<ThreadsView, 'threads' | 'on'>,
  pinned: readonly { key: string; name: string }[] = [],
): RailGroup[] {
  const groups = new Map<string, RailGroup & { shown: number[]; quiet: number[] }>()
  for (const chat of threads) {
    // the standing chat stands above the groups, in none of them
    if (chat.standing || (!chat.shown && chat.state === 'ended')) continue
    const fresh = chat.product === null && chat.newProduct !== null
    // no slug holds a colon, so a new product's key is nobody else's
    const key = chat.product ?? (chat.newProduct === null ? '' : `new:${newProductKey(chat.newProduct)}`)
    let group = groups.get(key)
    if (!group) {
      const name =
        chat.product === null
          ? (chat.newProduct ?? SEVERAL)
          : (on.find((one) => one.product === chat.product)?.name ?? chat.product)
      group = { key, product: chat.product, name, fresh, shown: [], quiet: [] }
      groups.set(key, group)
    }
    group[chat.shown ? 'shown' : 'quiet'].push(chat.thread)
  }
  // a product he pinned has its name here also with no chat of its own
  for (const { key, name } of pinned)
    if (!groups.has(key)) groups.set(key, { key, product: key, name, fresh: false, shown: [], quiet: [] })
  return [...groups.values()]
}

/** Blue: something new for him or waiting on him. Green: an agent works. */
export function dotOf(chat: Pick<ThreadListItemView, 'new' | 'state'>): 'new' | 'work' | null {
  if (chat.new || chat.state === 'asks' || chat.state === 'stuck') return 'new'
  return chat.state === 'works' ? 'work' : null
}

const dayOf = (at: Date): number => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
const DAY_MS = 86_400_000

/** The right end of a row: `now` while an agent works, today's time, `Yesterday`, else the day. */
export function chatTime(chat: Pick<ThreadListItemView, 'state' | 'since'>, now: Date): string {
  if (chat.state === 'works') return 'now'
  const at = new Date(chat.since)
  // a day of 23 or 25 hours is still one day
  const days = Math.round((dayOf(now) - dayOf(at)) / DAY_MS)
  if (days <= 0) return format.time(at, { hour: '2-digit', minute: '2-digit' })
  return days === 1 ? 'Yesterday' : format.date(at.getTime(), 'day')
}

/** The states in the order a chat is offered to go on with. */
const GO_ON_ORDER = ['asks', 'stuck', 'works', 'back', 'waits', 'quiet'] as const

/** At most three open chats: what asks him first, and inside a state the one that changed last. */
export function goOnWith<T extends Pick<ThreadsView['threads'][number], 'state' | 'since' | 'standing'>>(
  threads: readonly T[],
): T[] {
  return threads
    .flatMap((chat) => {
      const rank = (GO_ON_ORDER as readonly string[]).indexOf(chat.state)
      return chat.standing || rank < 0 ? [] : [{ chat, rank }]
    })
    .toSorted((a, b) => a.rank - b.rank || b.chat.since.localeCompare(a.chat.since))
    .slice(0, 3)
    .map(({ chat }) => chat)
}
