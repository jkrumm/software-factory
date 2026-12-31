import { useEffect, useRef } from 'react'

/** An empty line under a list: while it can be seen, `more` is asked for the next rows. */
export function MoreOnScroll({ when, more }: { when: boolean; more: () => void }) {
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!when || !line.current) return
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) more()
    })
    seen.observe(line.current)
    return () => seen.disconnect()
  }, [when, more])
  return <div ref={line} aria-hidden className="h-px" />
}
