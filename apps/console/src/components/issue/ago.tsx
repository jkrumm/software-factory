import { useFormat } from 'basalt-ui'
import { agoWords } from '@/lib/issue'
import { cn } from 'basalt-ui/core/cn'

/** A time as "5 min ago" with the absolute time on hover; `now` is the page's one clock. */
export function Ago({ iso, now, className }: { iso: string; now: number; className?: string }) {
  const f = useFormat()
  return (
    <time dateTime={iso} title={f.dateTime(new Date(iso), 'long')} className={cn('tabular-nums', className)}>
      {agoWords(iso, now)}
    </time>
  )
}
