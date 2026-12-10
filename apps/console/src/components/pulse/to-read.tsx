import { Link } from '@tanstack/react-router'
import type { Phase } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { useSizeClass } from 'basalt-ui/page'
import { Dot, LINE, LINE_DENSE, ListCard, MoreLink, ROW_LINK, roomFor } from '@/components/pulse/list-card'
import { useToRead } from '@/components/reading/data'
import { EMPTY_CAUSE } from '@/lib/next-page'
import { ageShort } from '@/lib/pulse-page'
import type { ReadingRow } from '@/lib/reading-list'

/** A Report opens in the peek (the shell takes the click); a collection opens in Reading. */
function Title({ row }: { row: ReadingRow }) {
  const body = (
    <span className="block truncate" title={row.title}>
      {row.title}
    </span>
  )
  if (row.kind === 'collection')
    return (
      <Link to="/artifacts/collections/$id" params={{ id: row.id }} className={ROW_LINK}>
        {body}
      </Link>
    )
  return (
    <Link to="/artifacts/$id" params={{ id: row.id }} className={ROW_LINK}>
      {body}
    </Link>
  )
}

/** The Reports and collections addressed to him that are new or revised since he read them: Reading's unread For you rows. */
export function ToRead({ now }: { now: number }) {
  const data = useToRead()
  const size = useSizeClass()
  const dense = size !== 'compact'
  const phase: Phase | 'loading' = data.list.isError
    ? { tag: 'error', message: data.list.error.message, retry: () => void data.list.refetch() }
    : data.loading
      ? 'loading'
      : 'ready'
  const shown = data.toRead.slice(0, roomFor(size))
  const more = data.toRead.length - shown.length
  return (
    <ListCard
      name="pulse-read"
      title="To read"
      label="the reading list"
      info="Reports written for you, and collections of them, that are new or revised since you read them, the newest change first. A line opens it; Reading lists them all."
      query={phase}
      empty={data.toRead.length === 0}
      cause={EMPTY_CAUSE.toRead}
      height={{ compact: 196, medium: 100, expanded: 124 }[size]}
    >
      <ul className="flex flex-col">
        {shown.map((row) => (
          <li key={row.key} data-testid="read-line" className={cn(dense ? LINE_DENSE : LINE, 'hover:bg-muted')}>
            <Dot lit />
            <div className="min-w-0 grow">
              <Title row={row} />
            </div>
            {row.revisions > 0 ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{`Rev ${row.revisions}`}</span>
            ) : null}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {ageShort(new Date(row.changedAt).toISOString(), now)}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 ? <MoreLink to="/reading">{more} more in Reading</MoreLink> : null}
    </ListCard>
  )
}
