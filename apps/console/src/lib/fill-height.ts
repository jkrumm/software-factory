import { useCallback, useState } from 'react'

/**
 * The height from an element's top to the foot of the page's scroller, so a column can fill the screen under whatever
 * stands above it. It is a floor: a longer column scrolls. Null until measured.
 */
export function useFillHeight(on: boolean): [(el: HTMLElement | null) => (() => void) | undefined, number | null] {
  const [height, setHeight] = useState<number | null>(null)
  const ref = useCallback(
    (el: HTMLElement | null) => {
      const scroller = el?.closest<HTMLElement>('main, [data-slot="scroll-area"]')
      if (!on || !el || !scroller) return undefined
      const read = () => {
        const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
        setHeight(Math.floor(scroller.clientHeight - top))
      }
      const watch = new ResizeObserver(read)
      watch.observe(scroller)
      read()
      return () => watch.disconnect()
    },
    [on],
  )
  return [ref, on ? height : null]
}
