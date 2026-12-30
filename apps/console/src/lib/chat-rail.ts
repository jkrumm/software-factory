import type { ThreadListItemView } from '@software-factory/contract'
import { format } from './format.ts'

export const DOT_WORDS = { new: 'new for you', work: 'an agent works' } as const

/** Blue: something new for him or waiting on him. Green: an agent works. */
export function dotOf(chat: Pick<ThreadListItemView, 'new' | 'state'>): 'new' | 'work' | null {
  if (chat.new || chat.state === 'asks' || chat.state === 'stuck') return 'new'
  return chat.state === 'works' ? 'work' : null
}

const dayOf = (at: Date): number => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
const DAY_MS = 86_400_000

/** The right end of a rail row: how long ago in minutes or hours, else the day; a chat at work says nothing there. */
export function railTime(chat: Pick<ThreadListItemView, 'state' | 'since'>, now: number): string {
  if (chat.state === 'works') return ''
  const at = Date.parse(chat.since)
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes >= 24 * 60) return format.date(at, 'day')
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${Math.max(minutes, 1)} min`
}

/** The right end of a row: `now` while an agent works, today's time, `Yesterday`, else the day. */
export function chatTime(chat: Pick<ThreadListItemView, 'state' | 'since'>, now: Date): string {
  if (chat.state === 'works') return 'now'
  const at = new Date(chat.since)
  // a day of 23 or 25 hours is still one day
  const days = Math.round((dayOf(now) - dayOf(at)) / DAY_MS)
  if (days <= 0) return format.time(at, { hour: '2-digit', minute: '2-digit' })
  return days === 1 ? 'Yesterday' : format.date(at.getTime(), 'day')
}
