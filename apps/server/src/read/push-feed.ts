import type { ReadChange } from '@software-factory/contract'
import { reportLine } from '../kernel/telemetry.ts'

export interface PushFeed<P> {
  /** the changes just read; answers the frame that is ready, if one is */
  poll: (changes: readonly ReadChange[]) => P | null
  /** resolves when the read in flight ends; null with none */
  reading: () => Promise<void> | null
}

/**
 * An answer carried by one connection of the change stream, so a page does not read it again. It never holds the stream
 * up: a change that moves it starts a read, a later poll takes what moved since the frame before.
 */
export function pushFeed<T, S, P>(options: {
  read: () => Promise<T | null>
  /** told of every change that moves the answer before the read, so no answer from before it is served */
  heard: (at: number) => void
  moves: (change: ReadChange) => boolean
  /** asked at every poll: something that writes no change, and moves the answer, happened since it was last asked */
  stirred?: (() => boolean) | undefined
  /** a burst of changes is one read: the next one starts no sooner than this after the last */
  gapMs: number
  /** what a frame says of `value` after `before` was sent (null: nothing moved), and what was sent with it */
  frame: (value: T, before: S | null) => { push: P | null; sent: S }
  /** the frame of a read that failed: the page asks by itself, and the next frame is whole */
  failed: P
  what: string
  now?: (() => number) | undefined
}): PushFeed<P> {
  const now = options.now ?? Date.now
  let dirty = false
  let lastRead = -Infinity
  let running: Promise<void> | null = null
  let ready: P | null = null
  let sent: S | null = null

  const read = async () => {
    try {
      const value = await options.read()
      if (!value) return
      const next = options.frame(value, sent)
      ready = next.push
      sent = next.sent
    } catch (error) {
      reportLine('warn', `the change stream has no ${options.what}: ${String(error)}`, 'read.push_feed_failed')
      sent = null
      ready = options.failed
    } finally {
      running = null
    }
  }

  return {
    poll(changes) {
      for (const change of changes) {
        if (!options.moves(change)) continue
        dirty = true
        options.heard(Date.parse(change.at))
      }
      if (options.stirred?.()) {
        dirty = true
        options.heard(now())
      }
      // taken first: a frame not yet taken is never written over, and the next read starts in this same poll
      const out = ready
      ready = null
      if (dirty && !running && now() - lastRead >= options.gapMs) {
        dirty = false
        lastRead = now()
        running = read()
      }
      return out
    },
    reading: () => running,
  }
}
