import { cn, vars } from 'basalt-ui/core/cn'
import type { SubscriptionRow } from '@/lib/subscriptions'

/** The week of one account: used solid, the forecast at its reset outlined, a tick where even use would stand. */
export function WeekBar({ row }: { row: SubscriptionRow }) {
  if (row.used === null) return <div aria-hidden className="h-2 rounded-full bg-muted" />
  const dead = row.word === 'none'
  return (
    <div
      data-bar
      className="relative h-2 rounded-full bg-muted"
      style={vars({ '--used': `${row.used}%`, '--ahead': `${row.ahead ?? 0}%`, '--even': `${row.even ?? 0}%` })}
    >
      <span className="sr-only">
        {[
          row.ahead === null ? null : `${row.ahead} % at the reset`,
          row.even === null ? null : `even use is at ${row.even} %`,
        ]
          .filter((part) => part !== null)
          .join(', ')}
      </span>
      {row.ahead === null ? null : (
        <span className="absolute inset-y-0 left-0 w-(--ahead) rounded-full border border-muted-foreground" />
      )}
      <span
        className={cn(
          'absolute inset-y-0 left-0 w-(--used) rounded-full',
          dead ? 'bg-muted-foreground' : 'bg-foreground',
        )}
      />
      {row.even === null ? null : <span className="absolute -inset-y-1 left-(--even) w-0.5 bg-primary" />}
    </div>
  )
}
