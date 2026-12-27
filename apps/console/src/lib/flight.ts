import { useSyncExternalStore } from 'react'

/** A send on its way, held outside the views: a tab left and opened again still finds it, and it cannot start twice. */
type Flight = { sending: boolean; failed: string | null }

const AT_REST: Flight = { sending: false, failed: null }
const flights = new Map<string, Flight>()
const watchers = new Set<() => void>()

function put(key: string, flight: Flight): void {
  flights.set(key, flight)
  for (const watcher of watchers) watcher()
}

/** Runs `work` once for `key` at a time; a refusal stays under the key until the next try. */
export function startFlight(key: string, work: () => Promise<void>, refused: (error: unknown) => string): void {
  if (flights.get(key)?.sending) return
  put(key, { sending: true, failed: null })
  work().then(
    () => put(key, AT_REST),
    (error: unknown) => put(key, { sending: false, failed: refused(error) }),
  )
}

export const useFlight = (key: string): Flight =>
  useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher)
      return () => watchers.delete(watcher)
    },
    () => flights.get(key) ?? AT_REST,
  )
