import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSplit } from '@/components/talk/chat-menu'

/** A touch this long on an answer of a talk brings out its action. */
const LONG_PRESS_MS = 500

/**
 * An answer of a talk with "Own chat from here" under it: on hover, by keyboard or by a long press, and always under
 * the newest answer. It starts a talk with what was said up to there, and asks nothing.
 */
export function OwnChat({
  thread,
  n,
  newest,
  children,
}: {
  thread: number
  /** the message of his that the answer is to */
  n: number
  newest: boolean
  children: ReactNode
}) {
  const split = useSplit(thread)
  const [held, setHeld] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const release = () => clearTimeout(timer.current)
  useEffect(() => release, [])
  return (
    <div
      className="group flex min-w-0 flex-col gap-1"
      onPointerDown={(event) => {
        if (event.pointerType === 'touch') timer.current = setTimeout(() => setHeld(true), LONG_PRESS_MS)
      }}
      onPointerUp={release}
      onPointerMove={release}
      onPointerCancel={release}
    >
      {children}
      <div
        className={cn(
          !newest &&
            !held &&
            'opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:pointer-events-none',
        )}
      >
        <Button variant="ghost" size="sm" onClick={() => split(n)}>
          <ArrowSquareOutIcon />
          Own chat from here
        </Button>
      </div>
    </div>
  )
}
