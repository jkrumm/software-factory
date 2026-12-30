import { useConnection as useStreamConnection } from 'basalt-ui/data'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { ageWords } from './age.ts'
import { isOfflineFailure } from './api.ts'
import { pollInterval, refreshingRead, staleReads, type PolledRead, type StaleRead } from './freshness.ts'
import { queryClient } from '@/queries/client'
import { streamHealth, subscribeStreamHealth, type Lateness } from './stream-health.ts'
import { getFailingSince, restartPhase, RESTART_WINDOW_MS, subscribeFailing } from './restart.ts'

const AGE_REFRESH_MS = 30_000
const cache = queryClient.getQueryCache()
const subscribeCache = (listener: () => void) => cache.subscribe(listener)

const subscribeOnline = (listener: () => void) => {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

/**
 * Bumped when a query's data or its set of observers changes: a snapshot a component can compare without holding the array of
 * queries. Not on `observerOptionsUpdated`, which every render of a component with a query fires, so a component that read
 * it and held a query itself would render for ever.
 */
let cacheVersion = 0
const VERSIONED = new Set(['added', 'removed', 'updated', 'observerAdded', 'observerRemoved'])
cache.subscribe((event) => {
  if (VERSIONED.has(event.type)) cacheVersion += 1
})
const getCacheVersion = () => cacheVersion

/** The reads on screen that poll, with the interval each is read at; a read nobody watches, or that does not poll, is not here. */
function polledReads(): PolledRead[] {
  return cache.getAll().flatMap((query) => {
    const intervals = query.observers.flatMap((observer) => {
      // the status at the top right watches its reads on every page: one of them counts only where a page shows it too
      const unshown = observer.options.enabled === false || observer.options.meta?.frame === true
      const interval = unshown ? null : pollInterval(observer.options.refetchInterval, query)
      return interval === null ? [] : [interval]
    })
    const intervalMs = Math.min(...intervals)
    return Number.isFinite(intervalMs)
      ? [
          {
            key: query.queryKey,
            updatedAt: query.state.dataUpdatedAt,
            intervalMs,
            refreshing: refreshingRead(query.state),
          },
        ]
      : []
  })
}

const RESTARTING_LABEL = 'Server restarting, reconnecting'

export interface Connection {
  label: string
  offline: boolean
  /** the server is restarting (a deploy): the data on screen stays, the page reconnects by itself */
  restarting: boolean
  live: boolean
  /** how late an open stream is; null while on time or not open */
  lateness: Lateness | null
  /** epoch ms of the stream's last frame; null before the first */
  lastEventAt: number | null
  /** epoch ms of the newest data any query holds; 0 when none */
  newestDataAt: number
  /** the clock the ages are measured against, refreshed every 30 s */
  now: number
  /** epoch ms of the oldest data a polled read holds; 0 when none */
  oldestPolledAt: number
  /** the polled reads whose data is older than their poll interval; none while the tab is hidden (a hidden tab does not poll) */
  stale: StaleRead[]
}

/** True while the server restarts: the stream dropped or a fetch got no answer, inside the restart window, browser online. */
export function useRestarting(): boolean {
  return useSyncExternalStore(
    subscribeRestarting,
    () => restartPhase({ failingSince: getFailingSince(), online: navigator.onLine, now: Date.now() }) === 'restarting',
  )
}

/** Wakes a reader when a restart can begin or end: a fetch fails or answers, the browser goes on- or offline, the window closes. */
function subscribeRestarting(notify: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    const since = getFailingSince()
    if (since === null) return
    const remaining = since + RESTART_WINDOW_MS - Date.now()
    if (remaining > 0) timer = setTimeout(notify, remaining + 1)
  }
  const offFailing = subscribeFailing(() => {
    arm()
    notify()
  })
  const offOnline = subscribeOnline(notify)
  arm()
  return () => {
    offFailing()
    offOnline()
    clearTimeout(timer)
  }
}

/** When the oldest of these reads landed; 0 while none has. */
function oldestLandedAt(reads: readonly PolledRead[]): number {
  const landed = reads.flatMap((read) => (read.updatedAt > 0 ? [read.updatedAt] : []))
  return landed.length > 0 ? Math.min(...landed) : 0
}

/** As old as what is on screen can be: the oldest polled read, else the newest of any, else now. */
export function screenReadAt(): number {
  const oldest = oldestLandedAt(polledReads())
  if (oldest > 0) return oldest
  const newest = cache.getAll().reduce((latest, q) => Math.max(latest, q.state.dataUpdatedAt), 0)
  return newest > 0 ? newest : Date.now()
}

/** The state of the stream for the Live indicator and its popover, and whether the data on screen is only a snapshot. */
export function useConnection(): Connection {
  // the change stream, as its binding feeds it (`createLive`)
  const { stream, lastFrameAt } = useStreamConnection()
  const live = stream === 'live'
  const lastEventAt = lastFrameAt ?? null
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const restarting = useRestarting()
  const { lateness } = useSyncExternalStore(subscribeStreamHealth, streamHealth)
  const failed = useSyncExternalStore(subscribeCache, () =>
    cache.getAll().some((q) => q.state.status === 'error' && isOfflineFailure(q.state.error)),
  )
  const newest = useSyncExternalStore(subscribeCache, () =>
    cache.getAll().reduce((latest, q) => Math.max(latest, q.state.dataUpdatedAt), 0),
  )
  const failingSince = useSyncExternalStore(subscribeFailing, getFailingSince)
  // re-render when a read lands: staleness is computed from the cache below
  useSyncExternalStore(subscribeCache, getCacheVersion)
  const streamLost = failingSince !== null && !live && !lateness
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), AGE_REFRESH_MS)
    return () => clearInterval(id)
  }, [])
  const polled = polledReads()
  const oldestPolledAt = oldestLandedAt(polled)
  const stale = document.visibilityState === 'hidden' ? [] : staleReads(polled, now)

  if (restarting) {
    return {
      label: RESTARTING_LABEL,
      offline: false,
      restarting,
      live: false,
      lateness: null,
      lastEventAt,
      newestDataAt: newest,
      now,
      oldestPolledAt,
      stale,
    }
  }
  if (!online || failed || streamLost) {
    const label = newest > 0 ? `Offline - snapshot from ${ageWords(Math.max(0, now - newest))}` : 'Offline'
    return {
      label,
      offline: true,
      restarting: false,
      live: false,
      lateness: null,
      lastEventAt,
      newestDataAt: newest,
      now,
      oldestPolledAt,
      stale,
    }
  }
  return {
    label: live ? 'Live' : 'Polling',
    offline: false,
    restarting: false,
    live,
    lateness,
    lastEventAt,
    newestDataAt: newest,
    now,
    oldestPolledAt,
    stale,
  }
}
