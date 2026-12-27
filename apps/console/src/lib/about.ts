import { ThreadAbout, THREAD_ABOUT_MAX } from '@software-factory/contract'
import { persisted } from 'basalt-ui'
import * as z from 'zod'
import type { Box } from './talk.ts'

/** The chips in a box that is not sent: they stay with its draft. */
export const aboutStore = (box: Box) =>
  persisted(`talk:about:${box}`, { version: 1, initial: [] as ThreadAbout[], schema: z.array(ThreadAbout) })

/** The chat he is in, or was in last. */
export const lastChat = persisted('talk:last', {
  version: 1,
  initial: null as number | null,
  schema: z.number().int().nullable(),
})

/** The same figure of the same place: asked about again, it takes the newer reading. */
const sameChip = (a: ThreadAbout, b: ThreadAbout): boolean =>
  a.label === b.label && a.read === b.read && a.address === b.address && a.args.join(' ') === b.args.join(' ')

/** The chips with one more; null when the box holds the most a message carries. */
export function withChip(chips: readonly ThreadAbout[], chip: ThreadAbout): ThreadAbout[] | null {
  if (chips.some((one) => sameChip(one, chip))) return chips.map((one) => (sameChip(one, chip) ? chip : one))
  return chips.length >= THREAD_ABOUT_MAX ? null : [...chips, chip]
}

interface Chat {
  thread: number
  endedAt: string | null
}

/** Where a chip goes: the chat he was in last while it is open, else the open one made last, else a new chat. */
export function chipBox(last: number | null, chats: readonly Chat[]): Box {
  const open = chats.filter((chat) => chat.endedAt === null)
  if (open.some((chat) => chat.thread === last)) return last as number
  return (
    open.reduce<number | null>((max, chat) => (max === null || chat.thread > max ? chat.thread : max), null) ?? 'new'
  )
}

/** A figure's words cut to what a chip holds, on one line. */
export const chipLine = (words: string, max: number): string => {
  const line = words.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
