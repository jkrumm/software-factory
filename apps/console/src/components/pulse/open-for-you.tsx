import { BooksIcon, FileTextIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { shotState } from 'basalt-ui/data'
import { LINK, ListCard, ROW_LINK } from '@/components/pulse/list-card'
import { EMPTY_CAUSE, type OpenLine, openLines } from '@/lib/next-page'
import { useOpenForYou } from '@/queries/needs'

/** A Report opens in the peek (the shell takes the click); a collection opens in Reading. */
function Title({ line }: { line: OpenLine }) {
  const body = (
    <span className="line-clamp-2 break-words" title={line.title}>
      {line.title}
    </span>
  )
  if (line.kind === 'collection')
    return (
      <Link to="/artifacts/collections/$id" params={{ id: line.id }} className={ROW_LINK}>
        {body}
      </Link>
    )
  return (
    <Link to="/artifacts/$id" params={{ id: line.id }} className={ROW_LINK}>
      {body}
    </Link>
  )
}

/** The Reports and collections addressed to him that are unread, wait on a reply or changed since he looked. */
export function OpenForYou() {
  const query = shotState(useOpenForYou())
  const { lines, more } = openLines(query.data?.items ?? [])
  return (
    <ListCard
      name="pulse-open"
      title="Open for you"
      info="Reports written for you, and collections of them: unread first, then those with comments of yours not yet answered, then those changed since you looked."
      query={query}
      empty={lines.length === 0}
      cause={EMPTY_CAUSE.open}
      height={216}
    >
      <ul className="flex flex-col">
        {lines.map((line) => {
          const Glyph = line.kind === 'collection' ? BooksIcon : FileTextIcon
          return (
            <li
              key={line.key}
              data-testid="open-line"
              className="relative flex min-w-0 gap-2 rounded-md px-2 py-1.5 hover:bg-muted"
            >
              <span className="flex h-5 shrink-0 items-center text-muted-foreground">
                <Glyph aria-hidden="true" className="size-icon" />
              </span>
              <div className="flex min-w-0 flex-col text-sm">
                <Title line={line} />
                <span className="text-xs text-muted-foreground tabular-nums">{line.about}</span>
              </div>
            </li>
          )
        })}
      </ul>
      {more > 0 ? (
        <Link to="/reading" className={`${LINK} inline-flex min-h-6 items-center self-start px-2 text-sm underline`}>
          {more} more in Reading
        </Link>
      ) : null}
    </ListCard>
  )
}
