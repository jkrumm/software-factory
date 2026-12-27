import { ReadChange } from '@software-factory/contract'
import type { QueryClient } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { bindInvalidation, createChannel, type Freshness, type Transport } from 'basalt-ui/data'
import { z } from 'zod'
import { ApiError } from './api.ts'
import {
  affected,
  AGGREGATE_ROOTS,
  altersNow,
  LIVE_SAFETY_MS,
  NOW_AFTER_MS,
  NOW_GAP_MS,
  POLL_MS,
  ROADMAP_DEBOUNCE_MS,
  STREAM_ROOTS,
  unlessMissing,
} from './policy.ts'

// The freshness of what the stream feeds; a query takes one, and its root needs its row in `policy.ts`.

/** A read the change stream keeps current: its changes refetch it, and it polls every 15 s while the stream is not open, once a minute as a safety while it is. */
export const streamFed = { class: 'pushed', fallback: POLL_MS, safety: LIVE_SAFETY_MS } satisfies Freshness

const statusOf = (error: unknown): number | null => (error instanceof ApiError ? error.status : null)

/** The part of a query a cadence reads here; naming no data type lets one class serve queries of any data. */
type Errored = { state: { error: unknown } }

/** As `streamFed`, but a read whose last answer was a 404 stops polling: nothing changes under a number no Issue has. */
export const streamFedUnlessMissing = {
  class: 'pushed',
  fallback: (query: Errored) => unlessMissing(POLL_MS, statusOf(query.state.error)),
  safety: (query: Errored) => unlessMissing(LIVE_SAFETY_MS, statusOf(query.state.error)),
} satisfies Freshness

/** A read the stream's changes refetch and no timer does: a long list that is only on screen now and then. */
export const streamInvalidated = { class: 'pushed', fallback: () => false, safety: false } satisfies Freshness

/** A read the stream feeds at its own pace: no change refetches it at once, a gap does, and it polls at this interval. */
export const debounced = {
  class: 'pushed',
  fallback: ROADMAP_DEBOUNCE_MS,
  safety: ROADMAP_DEBOUNCE_MS,
} satisfies Freshness

const GREETING = 'hello'

/** A change frame's `data:` carries no cursor: the frame's `id:` line is the cursor. One that does not parse alters every pushed query. */
const Frame = z.object({ data: ReadChange.omit({ cursor: true }) })

export interface LiveHooks {
  /** A connection was greeted: the server answers, and may be newer than this bundle. */
  greeted: () => void
  /** An open stream ended: the server may be restarting. */
  dropped: () => void
}

const REAL_CLOCK: Scheduler = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

/**
 * Reads the Overview (or the Flow room's map) again after a change at its own pace (`NOW_AFTER_MS`, `NOW_GAP_MS`). A read already on its way may have
 * begun before the change, so it is let finish and one more follows; it is never cancelled, or a busy factory would starve it.
 */
export function createNowPacer(client: QueryClient, clock: Scheduler = REAL_CLOCK, root: 'now' | 'flow-map' = 'now') {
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
    void client.invalidateQueries({ queryKey }, { cancelRefetch: false })
  }
  return {
    changed() {
      timer ??= clock.set(read, Math.max(NOW_AFTER_MS, lastRead + NOW_GAP_MS - clock.now()))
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
  { url = '/v1/stream', ...seam }: { url?: string; transport?: Transport; scheduler?: Scheduler } = {},
): { start: () => () => void } {
  const channel = createChannel({ url, resume: { param: 'since' }, greeting: GREETING, schema: Frame, ...seam })
  const pacers = (['now', 'flow-map'] as const).map((root) => createNowPacer(client, seam.scheduler, root))
  const binding = bindInvalidation(client, channel, {
    roots: STREAM_ROOTS,
    aggregates: AGGREGATE_ROOTS,
    greeting: GREETING,
    // writes nothing: it only sees every change before the map does
    patch: (frame) => {
      if (altersNow(frame.data)) for (const pacer of pacers) pacer.changed()
    },
    map: (frame) => affected(frame.data),
    ...(seam.scheduler && { scheduler: seam.scheduler }),
  })
  return {
    start() {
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
        for (const pacer of pacers) pacer.stop()
        stop()
      }
    },
  }
}
