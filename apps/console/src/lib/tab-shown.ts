import { useSyncExternalStore } from 'react'

const subscribe = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed)
  return () => document.removeEventListener('visibilitychange', changed)
}

/** Whether the tab is in front: a read that is only worth its cost while someone looks is off without it. */
export const useTabShown = (): boolean => useSyncExternalStore(subscribe, () => document.visibilityState !== 'hidden')
