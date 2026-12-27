import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { format } from './format.ts'

/** One product's part of the list of chats: the rows that stand, and the ones behind its number. */
export interface RailGroup {
  /** the product's slug; null: the chats over several products */
  product: string | null
  name: string
  /** chat numbers, in the order the read gives */
  shown: readonly number[]
  quiet: readonly number[]
}

const SEVERAL = 'Several products'

/**
 * The products in the order of the read (those over several products last), each with its `shown` chats and the open
 * ones behind its number. A product with no open or shown chat has no group.
 */
export function railGroups({ threads, on }: Pick<ThreadsView, 'threads' | 'on'>): RailGroup[] {
  const groups = new Map<string | null, { product: string | null; name: string; shown: number[]; quiet: number[] }>()
  for (const chat of threads) {
    // the standing chat stands above the groups, in none of them
    if (chat.standing || (!chat.shown && chat.state === 'ended')) continue
    let group = groups.get(chat.product)
    if (!group) {
      const name =
        chat.product === null ? SEVERAL : (on.find((one) => one.product === chat.product)?.name ?? chat.product)
      group = { product: chat.product, name, shown: [], quiet: [] }
      groups.set(chat.product, group)
    }
    group[chat.shown ? 'shown' : 'quiet'].push(chat.thread)
  }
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
