import { Link } from '@tanstack/react-router'
import type { Phase } from 'basalt-ui/cards'
import { Dot, LINK, ListCard, ROW_LINK } from '@/components/pulse/list-card'
import { useToRead } from '@/components/reading/data'
import { EMPTY_CAUSE } from '@/lib/next-page'
import { ageShort } from '@/lib/pulse-page'
import type { ReadingRow } from '@/lib/reading-list'

/** The lines shown before "more in Reading", so the card does not push the page past one screen. */
const SHOWN = 5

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
  const phase: Phase | 'loading' = data.list.isError
    ? { tag: 'error', message: data.list.error.message, retry: () => void data.list.refetch() }
    : data.loading
      ? 'loading'
      : 'ready'
  const shown = data.toRead.slice(0, SHOWN)
  const more = data.toRead.length - shown.length
  return (
    <ListCard
      name="pulse-read"
      title="To read"
      info="Reports written for you, and collections of them, that are new or revised since you read them, the newest change first. A line opens it; Reading lists them all."
      query={phase}
      empty={data.toRead.length === 0}
      cause={EMPTY_CAUSE.toRead}
      height={196}
    >
      <ul className="flex flex-col">
        {shown.map((row) => (
          <li
            key={row.key}
            data-testid="read-line"
            className="relative flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted"
          >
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
      {more > 0 ? (
        <Link to="/reading" className={`${LINK} inline-flex min-h-6 items-center self-start px-2 text-sm underline`}>
          {more} more in Reading
        </Link>
      ) : null}
    </ListCard>
  )
}
