import { DotsThreeIcon } from '@phosphor-icons/react'
import { Button } from 'basalt-ui/ui/button'
import type { ThingRef } from '@/lib/thing'
import { useActs } from './context'

/** The "..." of a thing on its own page or head: the menu its links open with a right click. */
export function ThingMore({ thing, label }: { thing: ThingRef; label: string }) {
  const acts = useActs()
  return (
    // on a touch screen the button's 44 px stand in a box of their own, or the line under a head's sentence takes them
    <span className="inline-flex shrink-0 items-center justify-center pointer-coarse:size-11">
      <Button
        variant="ghost"
        shape="icon"
        aria-label={label}
        aria-haspopup="menu"
        data-basalt-hit=""
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          acts.open(thing, { x: rect.left, y: rect.bottom })
        }}
      >
        <DotsThreeIcon weight="bold" className="size-icon" />
      </Button>
    </span>
  )
}
