import { Link } from '@tanstack/react-router'
import { Fragment } from 'react'
import { LINK } from '@/components/pulse/list-card'
import { useToRead } from '@/components/reading/data'
import { type PulseCount, pulseCounts } from '@/lib/pulse-page'
import { useSince } from '@/queries/needs'

/**
 * One line of counts above the roadmap: what is new to read and what shipped since his last visit. Each figure shows once its read is in. It reads and moves no marker, and writes nothing.
 */
export function Counts() {
  const read = useToRead()
  const since = useSince()
  const counts = pulseCounts({
    toRead: read.loading ? undefined : read.toRead,
    since: since.data,
  })
  return (
    <p data-testid="pulse-counts" className="flex min-h-6 min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
      {counts.map((count: PulseCount, at) => (
        <Fragment key={count.id}>
          <span data-count={count.id}>
            {count.to ? (
              <Link to={count.to} className={`${LINK} underline decoration-border`}>
                <span className="font-semibold tabular-nums">{count.value}</span> {count.words}
              </Link>
            ) : (
              <>
                <span className="font-semibold tabular-nums">{count.value}</span> {count.words}
              </>
            )}
          </span>
          {at < counts.length - 1 ? <span className="text-muted-foreground">·</span> : null}
        </Fragment>
      ))}
    </p>
  )
}
