import { useSyncExternalStore } from 'react'

const COARSE = '(pointer: coarse)'

/** Whether he points with a finger: keys are no hint there. */
export const useTouch = (): boolean =>
  useSyncExternalStore(
    (tell) => {
      const query = matchMedia(COARSE)
      query.addEventListener('change', tell)
      return () => query.removeEventListener('change', tell)
    },
    () => matchMedia(COARSE).matches,
  )
