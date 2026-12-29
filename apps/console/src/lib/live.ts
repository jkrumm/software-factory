import { AtWorkPush, ReadChange, StreamBeat } from '@software-factory/contract'
import { focusManager, type QueryClient } from '@tanstack/react-query'
import type { Channel, Scheduler } from 'basalt-ui'
import { bindInvalidation, createChannel, type Freshness, type Transport } from 'basalt-ui/data'
import { z } from 'zod'
import { ApiError } from './api.ts'
import { atWorkTaker } from './at-work-push.ts'
import {
  affected,
  AGGREGATE_ROOTS,
  altersFlowMap,
  altersNow,
  CHAT_GAP_MS,
  chatCardsMoved,
  isAgentHook,
  COUNTS_GAP_MS,
  NOW_AFTER_MS,
  NOW_GAP_MS,
  POLL_MS,
  PACE_MS,
  plansMoved,
  threadsMoved,
  ROADMAP_DEBOUNCE_MS,
  STREAM_ROOTS,
  THREADS_GAP_MS,
  unlessMissing,
} from './policy.ts'
import { noteChangeAt, watched } from './stream-health.ts'

// The freshness of what the stream feeds; a query takes one, and its root needs its row in `policy.ts`.

/**
 * How often a read is read again while the stream is on time. Not all a page shows moves by a change: a sample, a time that
 * passed, and a sum the server stores and renews behind the ask.
 */
const SAFETY_MS = 5 * 60_000

/**
 * A read the change stream keeps current: its changes refetch it, it polls at `every` while the stream is not on time,
 * and every `SAFETY_MS` while it is.
 */
export const fed = (every: number) => ({ class: 'pushed', fallback: every, safety: SAFETY_MS }) satisfies Freshness

/** As `fed`, read again every minute: the faults, which a host's samples, the GitHub budget and a hung loop move. */
export const fedMinutely = (every: number) => ({ class: 'pushed', fallback: every, safety: 60_000 }) satisfies Freshness

/** Fed by the stream, read every 15 s while the stream is not on time. */
export const streamFed = fed(POLL_MS)

const statusOf = (error: unknown): number | null => (error instanceof ApiError ? error.status : null)

/** The part of a query a cadence reads here; naming no data type lets one class serve queries of any data. */
type Errored = { state: { error: unknown } }

/** As `streamFed`, but a read whose last answer was a 404 stops polling: nothing changes under a number no Issue has. */
export const streamFedUnlessMissing = {
  class: 'pushed',
  fallback: (query: Errored) => unlessMissing(POLL_MS, statusOf(query.state.error)),
  safety: false,
} satisfies Freshness

/** A read the stream's changes refetch and no timer does: a long list that is only on screen now and then. */
export const streamInvalidated = { class: 'pushed', fallback: () => false, safety: false } satisfies Freshness

/** A read the stream feeds at its own pace: no change refetches it at once, a gap does, and it polls at this interval. */
export const debounced = fed(ROADMAP_DEBOUNCE_MS)

const GREETING = 'hello'
/** The server's beat: the channel replaces a connection silent for three of them. */
const BEAT_MS = 5_000

/** A change frame's `data:` carries no cursor: the frame's `id:` line is the cursor. One that does not parse alters every pushed query. */
const Change = z.object({ data: ReadChange.omit({ cursor: true }) })
const Frame = z.union([Change, z.object({ data: StreamBeat }), z.object({ data: AtWorkPush })])

export interface LiveHooks {
  /** A connection was greeted: the server answers, and may be newer than this bundle. */
  greeted: () => void
  /** An open stream ended: the server may be restarting. */
  dropped: () => void
}

/** Which views are paced, at what gap, and which changes move them. */
const PACED: readonly { root: string; gap: number; moved: typeof altersNow }[] = [
  ...Object.entries(PACE_MS).map(([root, gap]) => ({
    root,
    gap,
    moved: (change: Parameters<typeof altersNow>[0]) => affected(change)([root]),
  })),
  { root: 'now', gap: COUNTS_GAP_MS, moved: altersNow },
  { root: 'flow-map', gap: NOW_GAP_MS, moved: altersFlowMap },
  { root: 'threads', gap: THREADS_GAP_MS, moved: threadsMoved },
  ...(['threads', 'thread'] as const).map((root) => ({
    root,
    gap: CHAT_GAP_MS,
    moved: (change: Parameters<typeof chatCardsMoved>[0]) => chatCardsMoved(change) || isAgentHook(change),
  })),
  { root: 'plan-words', gap: CHAT_GAP_MS, moved: (change) => chatCardsMoved(change) || change.kind === 'plan' },
  ...(['plan-roadmap', 'plan-graph', 'runway'] as const).map((root) => ({
    root,
    gap: ROADMAP_DEBOUNCE_MS,
    moved: plansMoved,
  })),
]

const REAL_CLOCK: Scheduler = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

/**
 * Reads a costly view again after a change at its own pace, never sooner than `gap` after its last read. A read already on
 * its way may have begun before the change, so it is let finish and one more follows; it is never cancelled, or a busy
 * factory would starve it.
 */
export function createNowPacer(
  client: QueryClient,
  clock: Scheduler = REAL_CLOCK,
  root = 'now',
  gap: number = NOW_GAP_MS,
) {
  const queryKey = [root]
  let timer: unknown
  let lastRead = -Infinity
  const read = () => {
    timer = undefined
    if (client.isFetching({ queryKey, type: 'active' }) > 0) {
      timer = clock.set(read, NOW_AFTER_MS)
      return
    }
    lastRead = clock.now()
    // a hidden tab only marks the read, as the binding does: it is read when the tab shows again
    const refetchType = focusManager.isFocused() ? 'active' : 'none'
    void client.invalidateQueries({ queryKey, refetchType }, { cancelRefetch: false })
  }
  return {
    changed() {
      timer ??= clock.set(read, Math.max(NOW_AFTER_MS, lastRead + gap - clock.now()))
    },
    stop() {
      if (timer !== undefined) clock.clear(timer)
      timer = undefined
    },
  }
}

/**
 * The change stream bound to the cache; `start` opens it (`main.tsx`, at boot). The channel reconnects with backoff, on `online` and
 * when the tab shows again, resumes from the last cursor and starts over on a 410, and replaces a connection that stayed
 * silent for 45 s: the server's keepalive comes every 15 s, so that is a half-open socket or a machine that slept. The
 * binding invalidates the `pushed` queries a change can alter (`affected`) and moves them between their two cadences.
 */
export function createLive(
  client: QueryClient,
  hooks: LiveHooks,
  { url = '/v1/stream?at-work=1', ...seam }: { url?: string; transport?: Transport; scheduler?: Scheduler } = {},
): { start: () => () => void } {
  const channel = createChannel({
    url,
    resume: { param: 'since' },
    greeting: GREETING,
    heartbeatMs: BEAT_MS,
    schema: Frame,
    ...seam,
  })
  const pacers = PACED.map((paced) => ({
    ...paced,
    pacer: createNowPacer(client, seam.scheduler, paced.root, paced.gap),
  }))
  // beats are kept from the binding, so what reaches it is a change or nothing it can parse
  const take = atWorkTaker(client)
  const changes = watched(channel, seam.scheduler ?? REAL_CLOCK, (data) => {
    void take(data as AtWorkPush | undefined)
  }) as Channel<z.infer<typeof Change>>
  const binding = bindInvalidation(client, changes, {
    roots: STREAM_ROOTS,
    aggregates: AGGREGATE_ROOTS,
    greeting: GREETING,
    // writes nothing: it only sees every change before the map does
    patch: (frame) => {
      noteChangeAt(frame.data.at)
      for (const { moved, pacer } of pacers) if (moved(frame.data)) pacer.changed()
    },
    // a paced root is its pacer's alone; a gap in the stream still reads it again
    map: (frame) => {
      const alters = affected(frame.data)
      return (key) => !(String(key[0]) in PACE_MS) && alters(key)
    },
    ...(seam.scheduler && { scheduler: seam.scheduler }),
  })
  return {
    start() {
      // the raw channel: a late stream is no dropped server
      let status = channel.store.getSnapshot().status
      const offStatus = channel.store.subscribe(() => {
        const previous = status
        status = channel.store.getSnapshot().status
        if (status === previous) return
        if (status === 'live') hooks.greeted()
        else if (previous === 'live' && status === 'retrying') hooks.dropped()
      })
      const stop = binding.start()
      return () => {
        offStatus()
        for (const { pacer } of pacers) pacer.stop()
        stop()
      }
    },
  }
}
