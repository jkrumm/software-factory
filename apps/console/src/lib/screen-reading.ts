import { useEffect, useId, useSyncExternalStore } from 'react'
import type { Reading } from './sealed.ts'

/**
 * The readings the screen is drawn from, as the server stamped them: what the header's status takes its time from beside
 * the reads that poll. A screen hands its reading in and takes it back when it leaves.
 */
export interface ScreenReading {
  /** epoch ms of the server's read */
  at: number
  old: boolean
}

const held = new Map<string, ScreenReading>()
const listeners = new Set<() => void>()
let snapshot: readonly ScreenReading[] = []

function publish(): void {
  snapshot = [...held.values()]
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useScreenReading(reading: { state: Reading<unknown>['state']; readAt?: string | null }): void {
  const id = useId()
  const at = reading.state === 'loading' || !reading.readAt ? null : Date.parse(reading.readAt)
  const old = reading.state === 'old'
  useEffect(() => {
    if (at === null) return
    held.set(id, { at, old })
    publish()
    return () => {
      held.delete(id)
      publish()
    }
  }, [id, at, old])
}

export const useScreenReadings = (): readonly ScreenReading[] => useSyncExternalStore(subscribe, () => snapshot)
