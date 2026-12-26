import { useSyncExternalStore } from 'react'

const subscribe = (notify: () => void): (() => void) => {
  const view = window.visualViewport
  view?.addEventListener('resize', notify)
  view?.addEventListener('scroll', notify)
  return () => {
    view?.removeEventListener('resize', notify)
    view?.removeEventListener('scroll', notify)
  }
}

/** A difference under this is a browser's own bar moving, not a keyboard. */
const KEYBOARD_MIN_PX = 120

const read = (): number => {
  const view = window.visualViewport
  if (!view) return 0
  const covered = Math.round(window.innerHeight - view.height - view.offsetTop)
  return covered > KEYBOARD_MIN_PX ? covered : 0
}

/**
 * How many pixels the screen keyboard covers at the foot of the layout viewport. iOS Safari shrinks only the visual
 * viewport, so a footer stays under the keyboard unless it is lifted by this; where the browser resizes the layout it is 0.
 */
export const useKeyboardInset = (): number => useSyncExternalStore(subscribe, read, () => 0)
