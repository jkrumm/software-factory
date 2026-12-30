import { AtWorkPush, NowPush, ReadChange, StreamBeat } from '@software-factory/contract'
import { focusManager, type QueryClient } from '@tanstack/react-query'
import type { Channel, Scheduler } from 'basalt-ui'
import { bindInvalidation, createChannel, type Freshness, type Transport } from 'basalt-ui/data'
import { z } from 'zod'
import { ApiError } from './api.ts'
import { atWorkTaker } from './at-work-push.ts'
import { batched } from './batch.ts'
import { carried as carriedNow, nowTaker } from './now-push.ts'
import {
  affected,
  AGGREGATE_ROOTS,
  altersFlowMap,
  altersNow,
  CHAT_GAP_MS,
  chatCardsMoved,
  isAgentHook,
  COUNTS_GAP_MS,
  DUE_SPACING_MS,
  URGENT_SPACING_MS,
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
import { GREETING, noteChangeAt, watched } from './stream-health.ts'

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

/** The server's beat: the channel replaces a connection silent for three of them. */
const BEAT_MS = 5_000

/** A change frame's `data:` carries no cursor: the frame's `id:` line is the cursor. One that does not parse alters every pushed query. */
const Change = z.object({ data: ReadChange.omit({ cursor: true }) })
const Frame = z.union([
  Change,
  z.object({ data: StreamBeat }),
  z.object({ data: AtWorkPush }),
  z.object({ data: NowPush }),
])

export interface LiveHooks {
  /** A connection was greeted: the server answers, and may be newer than this bundle. */
  greeted: () => void
  /** An open stream ended: the server may be restarting. */
  dropped: () => void
  /** A frame this bundle cannot read: the server is newer, so the new bundle is asked for. */
  unread: () => void
}

type Moved = (change: Parameters<typeof altersNow>[0]) => boolean

/** The views read at a pace of their own: each shows where a change stands, so none waits for the others. */
const PACED: readonly { root: string; gap: number; moved: Moved }[] = [
  { root: 'flow-map', gap: NOW_GAP_MS, moved: altersFlowMap },
]

export const PACED_ROOTS: ReadonlySet<string> = new Set(PACED.map((paced) => paced.root))

/** One read that falls due with the others: no sooner than `gap` after its last. */
export interface Lane {
  root: string
  gap: number
  /** a word to him: it goes out sooner after the last request, and takes what else is due with it */
  urgent?: boolean
  moved: Moved
  /** the keys of the root it leaves alone */
  skip?: (key: readonly unknown[]) => boolean
}

const listed =
  (root: string): Moved =>
  (change) =>
    affected(change)([root])

/** The reads that fall due together. */
const DUE: readonly Lane[] = [
  // the counts of the last day come on the stream (`now-push.ts`): another window or a stretch of hours is read here
  { root: 'now', gap: COUNTS_GAP_MS, moved: altersNow, skip: carriedNow },
  ...Object.entries(PACE_MS).map(([root, gap]) => ({ root, gap, moved: listed(root) })),
  { root: 'threads', gap: THREADS_GAP_MS, moved: threadsMoved },
  ...(['threads', 'thread'] as const).map((root) => ({
    root,
    gap: CHAT_GAP_MS,
    moved: (change: Parameters<Moved>[0]) => chatCardsMoved(change) || isAgentHook(change),
  })),
  { root: 'plan-words', gap: CHAT_GAP_MS, moved: (change) => chatCardsMoved(change) || change.kind === 'plan' },
  ...(['plan-roadmap', 'plan-graph'] as const).map((root) => ({
    root,
    gap: ROADMAP_DEBOUNCE_MS,
    moved: plansMoved,
  })),
  // a chat's own words: read at once after a quiet spell
  ...(['thread', 'thread-notes', 'talk-marks'] as const).map((root) => ({
    root,
    gap: 0,
    urgent: true,
    moved: listed(root),
  })),
]

/** The roots `DUE` reads: the binding reads none of them at once. */
export const DUE_ROOTS: ReadonlySet<string> = new Set(DUE.map((lane) => lane.root))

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
 * Reads what falls due in one request. A read is due no sooner than its `gap` after its last one; the requests stand
 * `DUE_SPACING_MS` apart (`URGENT_SPACING_MS` for a chat's words) and each takes every read that is due by then, so a
 * page sends a handful a minute however many reads it shows. After a quiet spell a change is read at once.
 */
export function createDueReads(client: QueryClient, lanes: readonly Lane[], clock: Scheduler = REAL_CLOCK) {
  const pending = new Set<Lane>()
  // per lane: a chat's own words, read just now, do not hold back the read its cards are due
  const readAt = new Map<Lane, number>()
  let sentAt = -Infinity
  let urgentAt = -Infinity
  let timer: unknown
  let fireAt = Infinity

  const notBefore = (lane: Lane) => (readAt.get(lane) ?? -Infinity) + lane.gap
  const dueAt = (lane: Lane) =>
    Math.max(notBefore(lane), lane.urgent ? urgentAt + URGENT_SPACING_MS : sentAt + DUE_SPACING_MS)
  const skipped = new Map(lanes.flatMap((lane) => (lane.skip ? [[lane.root, lane.skip] as const] : [])))
  const read = (root: string) => ({
    queryKey: [root],
    predicate: (query: { queryKey: readonly unknown[] }) => !skipped.get(root)?.(query.queryKey),
  })
  const busy = (lane: Lane) => client.isFetching({ ...read(lane.root), type: 'active' }) > 0

  const disarm = () => {
    if (timer !== undefined) clock.clear(timer)
    timer = undefined
    fireAt = Infinity
  }
  const arm = () => {
    if (pending.size === 0) return
    const at = Math.max(clock.now() + NOW_AFTER_MS, Math.min(...Array.from(pending, dueAt)))
    if (at >= fireAt) return
    disarm()
    fireAt = at
    timer = clock.set(send, at - clock.now())
  }
  function send() {
    disarm()
    const now = clock.now()
    // a read on its way may have begun before the change: it is let finish and one more follows, never cancelled
    const ready = [...pending].filter((lane) => notBefore(lane) <= now && !busy(lane))
    if (ready.length === 0) return arm()
    sentAt = now
    if (ready.some((lane) => lane.urgent)) urgentAt = now
    const roots = new Set(ready.map((lane) => lane.root))
    for (const lane of pending) if (roots.has(lane.root)) pending.delete(lane)
    // a hidden tab only marks the reads, as the binding does: they are read when the tab shows again
    const refetchType = focusManager.isFocused() ? 'active' : 'none'
    batched(() => {
      for (const lane of ready) readAt.set(lane, now)
      for (const root of roots) {
        void client.invalidateQueries({ ...read(root), refetchType }, { cancelRefetch: false })
      }
    })
    arm()
  }
  return {
    changed(change: Parameters<Moved>[0]) {
      for (const lane of lanes) {
        if (!lane.moved(change)) continue
        // what the page does not show costs no request: it is only marked, and sets the pace of nothing
        if (client.getQueryCache().findAll({ ...read(lane.root), type: 'active' }).length > 0) pending.add(lane)
        else void client.invalidateQueries({ ...read(lane.root), refetchType: 'none' })
      }
      arm()
    },
    stop() {
      pending.clear()
      disarm()
    },
  }
}

/**
 * A gap read that follows a stream which kept its place is no gap: every change in between is told again. Longer than the
 * binding's slower tier waits at most (10 s), since it asks at flush time. It is also how long after a lost cursor the
 * stream still reads everything.
 */
const RESUMED_MS = 11_000

/**
 * The change stream bound to the cache; `start` opens it (`main.tsx`, at boot). The channel reconnects with backoff, on `online` and
 * when the tab shows again, resumes from the last cursor and starts over on a 410, and replaces a connection that stayed
 * silent for 45 s: the server's keepalive comes every 15 s, so that is a half-open socket or a machine that slept. The
 * binding invalidates the `pushed` queries a change can alter (`affected`) and moves them between their two cadences.
 */
export function createLive(
  client: QueryClient,
  hooks: LiveHooks,
  { url = '/v1/stream?at-work=1&now=1', ...seam }: { url?: string; transport?: Transport; scheduler?: Scheduler } = {},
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
  const clock = seam.scheduler ?? REAL_CLOCK
  const due = createDueReads(client, DUE, clock)
  // a stream that dropped and resumed from its cursor, or was late and is on time again, replays what it missed, so
  // nothing is read for the gap. A lost cursor is the one gap: it reads everything, and so does the next `RESUMED_MS`.
  let keptAt = -Infinity
  let lost = false
  let lostAt = -Infinity
  let seen = false
  // beats are kept from the binding, so what reaches it is a change or nothing it can parse
  const takeWork = atWorkTaker(client)
  const takeNow = nowTaker(client)
  const changes = watched(channel, clock, {
    take: {
      'at-work': (data) => void takeWork(data as AtWorkPush | undefined),
      now: (data) => void takeNow(data as NowPush | undefined),
    },
    lost: () => (lost = true),
    kept: () => (keptAt = clock.now()),
    unread: hooks.unread,
  }) as Channel<z.infer<typeof Change>>
  const binding = bindInvalidation(client, changes, {
    roots: STREAM_ROOTS,
    aggregates: AGGREGATE_ROOTS,
    greeting: GREETING,
    onGap: () => lost || clock.now() - lostAt < RESUMED_MS || clock.now() - keptAt >= RESUMED_MS,
    // writes nothing: it only sees every change before the map does
    patch: (frame) => {
      noteChangeAt(frame.data.at)
      for (const { moved, pacer } of pacers) if (moved(frame.data)) pacer.changed()
      due.changed(frame.data)
    },
    // a paced root is its pacer's alone; a gap in the stream still reads it again
    map: (frame) => {
      const alters = affected(frame.data)
      return (key) => !DUE_ROOTS.has(String(key[0])) && alters(key)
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
        if (status !== 'live') lost = false
        else if (lost) {
          lostAt = clock.now()
          lost = false
        } else if (seen) keptAt = clock.now()
        if (status === 'live') seen = true
        if (status === 'live') hooks.greeted()
        else if (previous === 'live' && status === 'retrying') hooks.dropped()
      })
      const stop = binding.start()
      return () => {
        offStatus()
        for (const { pacer } of pacers) pacer.stop()
        due.stop()
        stop()
      }
    },
  }
}
