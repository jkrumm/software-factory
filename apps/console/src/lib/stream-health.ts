import type { Channel, ChannelState, Delivered, Scheduler } from 'basalt-ui'
import { atMost } from './at-most.ts'

// Whether the change stream can be trusted: open, heard from in the last seconds, and not late by its own word. While it
// is, no read polls; while it is not, the reads poll and the status says so.

/** The stream is late when its oldest held change has waited this long. */
const LATE_MS = 10_000
/** It is silent when no frame came for this long: the server beats every 5 seconds. */
export const SILENT_MS = 11_000
/** What `GET /v1/stream` names a beat. */
const BEAT = 'beat'
/** The connection's greeting: a signal of the connection, never a change. */
export const GREETING = 'hello'
/** An unreadable frame reaches the binding at most this often: each one would read every pushed query. */
const UNREADABLE_READ_MS = 60_000

export interface Lateness {
  ms: number
  silent: boolean
}

export interface StreamHealth {
  /** how late an open stream is; null while on time, and while it is not open at all */
  lateness: Lateness | null
  /** epoch ms from which the stream has been on time without a break; null while it is not */
  since: number | null
}

const UNHEARD: StreamHealth = { lateness: null, since: null }

let health = UNHEARD
const listeners = new Set<() => void>()

function publish(next: StreamHealth): void {
  if (next.since === health.since && next.lateness?.ms === health.lateness?.ms && !next.lateness === !health.lateness)
    return
  health = next
  for (const listener of listeners) listener()
}

export const streamHealth = (): StreamHealth => health

export const subscribeStreamHealth = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The clocks of the server and the page may differ by this much. */
const SKEW_MS = 30_000

/**
 * No answer is held longer: what stops being written (a sampler that died) says nothing on the stream, and must turn grey.
 * On a running factory the host's readings read the screens again every minute.
 */
const HOLD_MS = 10 * 60_000

/** An answer the server stamped at `at` (epoch ms) is still current: every change since would have read it again. */
export const heldByStream = (at: number, now: number): boolean =>
  health.since !== null && at >= health.since - SKEW_MS && now - at < HOLD_MS

let changedAt = 0

/** The time of the newest change heard of, as the server stamped it; 0 before the first. */
export const lastChangeAt = (): number => changedAt

export function noteChangeAt(iso: string): void {
  const at = Date.parse(iso)
  if (at > changedAt) changedAt = at
}

/** What the watched channel hands on beside the frames: what takes the answers the stream carries, and a dropped stream. */
export interface Carried {
  /** by the frame's event name; undefined: a frame that did not parse */
  take?: Readonly<Record<string, (data: unknown) => void>>
  /** the stream was late or silent and is on time again while open: what it held is told as changes, so nothing is read again */
  kept?: () => void
  /** the stream lost its place (a 410 or no cursor): what moved in between is not told again */
  lost?: () => void
  /** a frame this bundle cannot read (the greeting aside): the server may be newer than the page */
  unread?: () => void
}

const lagOf = (data: unknown): number => {
  const lag = typeof data === 'object' && data !== null && 'lagMs' in data ? data.lagMs : 0
  return typeof lag === 'number' ? lag : 0
}

/**
 * The channel as the cache is bound to it: a beat never reaches the binding, nor do the answers the stream carries
 * (`carried.take`), and a late or silent stream reads as not live, so every stream-fed query moves to its polling
 * cadence. Back on time it is live again with no gap read (`carried.kept`): what it held arrives as changes.
 */
export function watched<F>(channel: Channel<F>, clock: Scheduler, carried: Carried = {}): Channel<F> {
  let lateness: Lateness | null = null
  let timer: unknown
  let heardAt = 0
  let shown: { raw: ChannelState; state: ChannelState } | undefined
  const moved = new Set<() => void>()

  const settle = (next: Lateness | null) => {
    const onTime = next === null && channel.store.getSnapshot().status === 'live'
    const flipped = !next !== !lateness
    // before anything hears of it: the binding decides its gap read as it is told
    if (onTime && lateness !== null) carried.kept?.()
    lateness = next
    publish({ lateness: next, since: onTime ? (health.since ?? clock.now()) : null })
    if (flipped) for (const listener of moved) listener()
  }
  const disarm = () => {
    if (timer !== undefined) clock.clear(timer)
    timer = undefined
  }
  const arm = (ms: number) => {
    disarm()
    timer = clock.set(() => {
      settle({ ms: clock.now() - heardAt, silent: true })
      arm(SILENT_MS)
    }, ms)
  }
  const heard = (delivered: Delivered<F>) => {
    if (delivered.kind !== 'frame') return
    heardAt = clock.now()
    arm(SILENT_MS)
    if (delivered.event !== BEAT) {
      // a change says nothing of the lag: it only ends a silence
      settle(lateness?.silent ? null : lateness)
      return
    }
    const lag = delivered.ok ? lagOf((delivered.value as { data?: unknown }).data) : 0
    settle(lag > LATE_MS ? { ms: lag, silent: false } : null)
  }
  const snapshot = (): ChannelState => {
    const raw = channel.store.getSnapshot()
    if (!lateness || raw.status !== 'live') return raw
    if (shown?.raw !== raw) shown = { raw, state: { ...raw, status: 'connecting' } }
    return shown.state
  }

  return {
    frames: (signal) => channel.frames(signal),
    subscribe(on) {
      const offStatus = channel.store.subscribe(() => {
        if (channel.store.getSnapshot().status === 'live') return
        disarm()
        settle(null)
      })
      let unreadable: Delivered<F> | undefined
      const readUnreadable = atMost(
        () => {
          if (unreadable) on(unreadable)
        },
        UNREADABLE_READ_MS,
        clock,
      )
      const off = channel.subscribe((delivered) => {
        heard(delivered)
        if (delivered.kind === 'frame' && !delivered.ok && delivered.event !== GREETING) carried.unread?.()
        if (delivered.kind === 'frame' && delivered.event === BEAT) return
        const take = delivered.kind === 'frame' ? carried.take?.[delivered.event] : undefined
        if (take && delivered.kind === 'frame') {
          take(delivered.ok ? (delivered.value as { data?: unknown }).data : undefined)
          return
        }
        if (delivered.kind === 'reset') carried.lost?.()
        if (delivered.kind === 'frame' && !delivered.ok && delivered.event !== GREETING) {
          unreadable = delivered
          readUnreadable.call()
          return
        }
        on(delivered)
      })
      return () => {
        off()
        offStatus()
        readUnreadable.stop()
        unreadable = undefined
        disarm()
        lateness = null
        publish(UNHEARD)
      }
    },
    store: {
      subscribe(listener) {
        moved.add(listener)
        const off = channel.store.subscribe(listener)
        return () => {
          moved.delete(listener)
          off()
        }
      },
      getSnapshot: snapshot,
      getServerSnapshot: () => channel.store.getServerSnapshot(),
    },
  }
}
