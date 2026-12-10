import { useFormat } from 'basalt-ui'
import { ageShort, ageWords } from '@/lib/age'
import { cn } from 'basalt-ui/core/cn'

/** The age as a mono `<time>`; the absolute time is its title. */
export function Age({
  since,
  now,
  short = false,
  className,
}: {
  since: string
  now: number
  /** without "ago", for a line whose title needs the room */
  short?: boolean
  className?: string
}) {
  const f = useFormat()
  return (
    <time
      dateTime={since}
      title={f.dateTime(new Date(since), 'long')}
      className={cn('font-mono text-xs tabular-nums text-muted-foreground', className)}
    >
      {(short ? ageShort : ageWords)(Math.max(0, now - Date.parse(since)))}
    </time>
  )
}
