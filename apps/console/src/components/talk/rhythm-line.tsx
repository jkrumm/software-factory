import type { ThreadView } from '@software-factory/contract'
import { ClockIcon, StopIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { format } from '@/lib/format'
import { everyWords } from '@/lib/talk'

type Rhythm = NonNullable<ThreadView['rhythm']>

const day = (at: Date): string => format.date(at, 'long', { year: undefined })

const untilWords = (until: string): string => day(new Date(`${until}T12:00:00`))

function nextWords(next: string, atNow: number): string {
  const at = new Date(next)
  const now = new Date(atNow)
  const time = format.time(at, { hour: '2-digit', minute: '2-digit' })
  return format.date(at) === format.date(now) ? time : `${day(at)}, ${time}`
}

/** The chat's clock over the box, and the one way to take it away. */
export function RhythmLine({ rhythm, busy, onStop }: { rhythm: Rhythm; busy: boolean; onStop: () => void }) {
  const now = useNow(60_000)
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="talk-rhythm" data-shot="talk-rhythm">
      <ClockIcon className="shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-sm text-muted-foreground tabular-nums">
        Looks {everyWords(rhythm.every)} until {untilWords(rhythm.until)}
        {rhythm.next ? `, next ${nextWords(rhythm.next, now)}` : ''}
      </p>
      <Button variant="ghost" size="sm" className="shrink-0" disabled={busy} onClick={onStop}>
        <StopIcon />
        Stop looking
      </Button>
    </div>
  )
}
