import { SessionStory } from '@software-factory/contract'
import type { QueryClient } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { createChannel, type Transport } from 'basalt-ui/data'
import * as z from 'zod'

// The story of an agent at work, pushed as it grows (`GET /v1/sessions/:id/story/stream`), so its page reads nothing by
// the second. While no story frame has arrived on an open connection, the page reads by itself as it did.

/** The server beats every 5 seconds. */
const BEAT_MS = 5_000
const Frame = z.looseObject({})

/** The story as the page holds it: every entry read so far, and whether older ones were never read. */
export type Story = SessionStory & { earlier: boolean }

/** A pushed piece behind what is held: entries already there are not added twice. */
export function appendStory(held: Story, read: SessionStory): Story {
  const last = held.entries.at(-1)?.n ?? -1
  return {
    ...read,
    entries: [...held.entries, ...read.entries.filter((entry) => entry.n > last)],
    earlier: held.earlier,
    more: false,
  }
}

/**
 * What a read of its own resolves to. The stream may have appended while the read was away (`now` is not the `before` it
 * was asked from): the pushed words stand then, and no entry is lost.
 */
export function afterRead(before: Story | undefined, now: Story | undefined, read: Story): Story {
  if (!now || now === before) return read
  return { ...now, entries: appendStory(now, read).entries }
}

export interface Follow {
  subscribe: (listener: () => void) => () => void
  /** a story frame came and the connection has stayed open since */
  live: () => boolean
}

function createFollow(
  client: QueryClient,
  session: string,
  seam: { transport?: Transport; scheduler?: Scheduler },
): Follow {
  const key = ['story', session]
  const listeners = new Set<() => void>()
  let live = false
  let stop: (() => void) | undefined
  const set = (next: boolean) => {
    if (next === live) return
    live = next
    for (const listener of listeners) listener()
  }
  const open = () => {
    // a channel of its own each time: one kept open would send no first frame again, and the page would read by itself
    const channel = createChannel({
      url: () => {
        const after = client.getQueryData<Story>(key)?.entries.at(-1)?.n
        const path = `/v1/sessions/${encodeURIComponent(session)}/story/stream`
        return after === undefined ? path : `${path}?after=${after}`
      },
      heartbeatMs: BEAT_MS,
      schema: Frame,
      ...seam,
    })
    const offStatus = channel.store.subscribe(() => {
      if (channel.store.getSnapshot().status !== 'live') set(false)
    })
    const off = channel.subscribe((delivered) => {
      if (delivered.kind !== 'frame' || delivered.event !== 'story' || !delivered.ok) return
      const read = SessionStory.safeParse((delivered.value as { data?: unknown }).data)
      const held = client.getQueryData<Story>(key)
      if (!read.success || !held) return set(false)
      client.setQueryData<Story>(key, appendStory(held, read.data))
      set(true)
    })
    return () => {
      off()
      offStatus()
      set(false)
    }
  }
  return {
    subscribe(listener) {
      listeners.add(listener)
      stop ??= open()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        stop?.()
        stop = undefined
      }
    },
    live: () => live,
  }
}

const follows = new WeakMap<QueryClient, Map<string, Follow>>()

/** One connection a session, however many parts of the page read its story. */
export function storyFollow(
  client: QueryClient,
  session: string,
  seam: { transport?: Transport; scheduler?: Scheduler } = {},
): Follow {
  const held = follows.get(client) ?? new Map<string, Follow>()
  follows.set(client, held)
  const follow = held.get(session) ?? createFollow(client, session, seam)
  held.set(session, follow)
  return follow
}
