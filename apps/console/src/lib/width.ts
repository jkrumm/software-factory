import { useCallback, useSyncExternalStore } from 'react'

/**
 * The element's width in px, live; 0 until there is one. It is read while rendering, so a layout chosen by width is
 * right at the first paint: drawn wide and narrowed after, its text would re-wrap under a restored scroll.
 */
export function useWidth(element: Element | null): number {
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!element) return () => {}
      const observer = new ResizeObserver(changed)
      observer.observe(element)
      return () => observer.disconnect()
    },
    [element],
  )
  return useSyncExternalStore(subscribe, () => element?.clientWidth ?? 0)
}
