import { XIcon } from '@phosphor-icons/react'
import { useLocation } from '@tanstack/react-router'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { useSyncExternalStore } from 'react'
import { heldHour, releaseHour, subscribeHeldHour, type HeldHour } from '@/lib/held-hour'
import { bucketName } from '@/lib/now'
import { peekOf } from '@/lib/peek'
import { popupOpen } from '@/lib/shortcuts'

export const useHeldHour = (): HeldHour | null => useSyncExternalStore(subscribeHeldHour, heldHour, () => null)

/** The words in a page's head for the hour he pointed at, away from the Overview, whose clock marks it and takes Escape itself. */
export function HeldHourWords() {
  const held = useHeldHour()
  const away = useLocation({ select: (location) => location.pathname !== '/' })
  // Escape closes an open peek first; the hour stays
  const peeking = useLocation({ select: (location) => peekOf(location.search) !== null })
  useHotkey(
    'Escape',
    () => {
      if (!popupOpen()) releaseHour()
    },
    { enabled: held !== null && away && !peeking, preventDefault: false, stopPropagation: false },
  )
  if (!held || !away) return null
  return (
    <p data-testid="held-hour" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground tabular-nums">
      The hour you pointed at: {bucketName(held, 'hour')}
      <Button variant="ghost" size="sm" data-basalt-hit="" onClick={releaseHour}>
        <XIcon />
        Let go
      </Button>
    </p>
  )
}
