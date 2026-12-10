import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Dot, LINE, LINE_DENSE, ListCard, MoreLink, ROW_LINK, roomFor } from '@/components/pulse/list-card'
import { EMPTY_CAUSE, type WaitsLine, waitsLines, waitsShown } from '@/lib/next-page'
import { needsFilters } from '@/lib/filters'
import { ageShort } from '@/lib/pulse-page'
import { useNeeds } from '@/queries/needs'

/** The title of a line, linked to the item on Needs you (a paused Issue to its page); a planning line has no page. */
function Title({ line }: { line: WaitsLine }) {
  const { target, words } = line
  const body = (
    <span className="block truncate" title={words}>
      {words}
    </span>
  )
  if (target === null) return body
  if (target.type === 'issue')
    return (
      <Link to="/issues/$id" params={{ id: target.id }} data-keynav="" className={ROW_LINK}>
        {body}
      </Link>
    )
  if (target.type === 'switches')
    return (
      <Link to="/needs-you" data-keynav="" className={ROW_LINK}>
        {body}
      </Link>
    )
  return (
    <Link to="/needs-you" search={needsFilters.field.item.link(target.id).search} data-keynav="" className={ROW_LINK}>
      {body}
    </Link>
  )
}

/** What waits on him: one line per act or hold, in the read's order, and how many more. It reads and moves no marker. */
export function WaitsOnYou({ now }: { now: number }) {
  const query = shotState(useNeeds())
  const size = useSizeClass()
  const dense = size !== 'compact'
  const lines = query.data ? waitsLines(query.data) : []
  const { shown, more } = waitsShown(lines, query.data?.counts.yours ?? 0, roomFor(size))
  return (
    <ListCard
      name="pulse-waits"
      title="Waits on you"
      info="Your Errands, Decisions, reviews and gates and the holds you set, the one that holds the most first, then the product that runs dry first. At most five, four at the desk and three on a tablet, then how many more of yours there are; a line opens its card on Needs you."
      label="what waits on you"
      query={query}
      empty={lines.length === 0}
      cause={EMPTY_CAUSE.waits}
      height={{ compact: 196, medium: 100, expanded: 124 }[size]}
    >
      <ol className="flex flex-col">
        {shown.map((line) => (
          <li
            key={line.key}
            data-testid="waits-line"
            className={cn(dense ? LINE_DENSE : LINE, 'has-[a]:hover:bg-muted')}
          >
            <Dot lit={line.acts} />
            <div className="min-w-0 grow">
              <span className="sr-only">{line.kind}: </span>
              <Title line={line} />
            </div>
            {line.since ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ageShort(line.since, now)}</span>
            ) : null}
          </li>
        ))}
      </ol>
      {more > 0 ? <MoreLink to="/needs-you">{more} more on Needs you</MoreLink> : null}
    </ListCard>
  )
}
