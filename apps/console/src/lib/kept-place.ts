import { useEffect, useState } from 'react'
import { placeWhenReady } from './scroll-keep.ts'
import { keepPlace, placeOf } from './tabs.ts'

/** The id of the scroll area a Markdown document (and a narrow pane) scrolls in. */
const DOCUMENT = 'artifact-document'

/**
 * Puts the owner back where he was in this document, and notes where he goes. An HTML document scrolls inside its frame,
 * which reports and takes its own place (`artifact-content.tsx`).
 */
export function useKeptPlace(root: HTMLElement | null, key: string | null, restore = true) {
  // read once, at the opening: a click that drops the passage must not scroll the page back
  const [restoring] = useState(restore)
  useEffect(() => {
    if (!root || !key) return
    const selector = `[data-scroll-restoration-id="${DOCUMENT}"]`
    const note = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.matches(selector)) keepPlace(key, event.target.scrollTop)
    }
    root.addEventListener('scroll', note, { capture: true, passive: true })
    // a passage the address asks for wins over where he was: the page scrolls there instead
    const top = restoring ? placeOf(key) : 0
    const stop =
      top > 0
        ? placeWhenReady(
            {
              box: () => root.querySelector<HTMLElement>(selector),
              boxes: () => [],
              loading: () => root.querySelector('[data-skeleton]') !== null,
            },
            { [DOCUMENT]: { top, left: 0 } },
            root,
          )
        : undefined
    return () => {
      stop?.()
      root.removeEventListener('scroll', note, { capture: true })
    }
  }, [root, key, restoring])
}
