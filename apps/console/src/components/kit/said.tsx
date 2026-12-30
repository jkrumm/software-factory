import { CaretDownIcon, CaretUpIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'

/** His own words, cut at three lines; the rest is one press away. */
export function Said({ words }: { words: string }) {
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const measure = (node: HTMLParagraphElement | null) => {
    if (!node) return
    const observer = new ResizeObserver(() => setCut(node.scrollHeight > node.clientHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }
  return (
    <>
      <p ref={measure} className={cn('whitespace-pre-wrap wrap-anywhere', !open && 'line-clamp-3')}>
        {words}
      </p>
      {cut || open ? (
        <Button variant="ghost" size="sm" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <CaretUpIcon aria-hidden="true" /> : <CaretDownIcon aria-hidden="true" />}
          {open ? 'Less' : 'All of it'}
        </Button>
      ) : null}
    </>
  )
}
