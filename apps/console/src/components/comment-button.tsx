import { ChatCircleIcon } from '@phosphor-icons/react'
import { vars } from 'basalt-ui'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Selected } from '@/components/artifact-content'

const GAP = 6
const WIDTH = 120
const HEIGHT = 44

/** Where the button stands: under the end of the words, above them on touch, where the phone's own menu stands below. */
function spot(selected: Selected): { top: number; left: number } {
  const lines = selected.range ? [...selected.range.getClientRects()].filter((line) => line.width > 1) : []
  const touch = window.matchMedia('(pointer: coarse)').matches
  const line = (touch ? lines[0] : lines.at(-1)) ?? null
  const rect = line ?? { ...selected.rect, width: 0, right: selected.rect.left }
  const top = touch ? rect.top - HEIGHT - GAP : rect.bottom + GAP
  const center = touch ? rect.left + rect.width / 2 : rect.right
  return {
    top: Math.max(8, Math.min(window.innerHeight - HEIGHT - 8, top)),
    left: Math.max(8, Math.min(window.innerWidth - WIDTH - 8, center - WIDTH / 2)),
  }
}

/** The "Comment" button at the words he selected: a press, or C, opens the comment box on them. */
export function CommentButton({
  selected,
  onStart,
  onDismiss,
}: {
  selected: Selected
  onStart: () => void
  onDismiss: () => void
}) {
  const button = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(() => spot(selected))
  // the browser's top layer, so it stands over a filled window too
  useEffect(() => {
    button.current?.showPopover()
  }, [])
  useEffect(() => {
    const move = () => setAt(spot(selected))
    move()
    // a press anywhere else lets the words go
    const press = (event: PointerEvent) => {
      if (!button.current?.contains(event.target as Node)) onDismiss()
    }
    window.addEventListener('scroll', move, { capture: true, passive: true })
    window.addEventListener('resize', move)
    document.addEventListener('pointerdown', press)
    return () => {
      window.removeEventListener('scroll', move, { capture: true })
      window.removeEventListener('resize', move)
      document.removeEventListener('pointerdown', press)
    }
  }, [selected, onDismiss])
  useHotkey('C', onStart)
  // before the page's own Esc, which would go back
  useHotkey(
    'Escape',
    (event) => {
      event.preventDefault()
      event.stopPropagation()
      onDismiss()
    },
    { capture: true },
  )
  return createPortal(
    <div
      ref={button}
      popover="manual"
      className="fixed inset-auto top-(--top) left-(--left) z-overlay m-0 overflow-visible border-0 bg-transparent p-0"
      style={vars({ '--top': `${at.top}px`, '--left': `${at.left}px` })}
    >
      <Button
        type="button"
        size="sm"
        // the press must not take the selection away before the click lands
        onMouseDown={(event) => event.preventDefault()}
        onClick={onStart}
      >
        <ChatCircleIcon aria-hidden="true" />
        Comment
      </Button>
    </div>,
    document.body,
  )
}
