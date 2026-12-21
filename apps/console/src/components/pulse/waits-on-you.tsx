import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Dot, LINE, LINE_DENSE, ListCard, MoreLink, ROW_LINK, roomFor } from '@/components/pulse/list-card'
import { EMPTY_CAUSE, type WaitsLine, waitsLines, waitsShown } from '@/lib/next-page'
import { needsFilters } from '@/lib/filters'
import { ageShort } from '@/lib/pulse-page'
import { useNeeds } from '@/queries/needs'
import { usePulse } from '@/queries/pulse'

/** The title of a line, linked to the item on Needs you; a planning line has no page. */
function Title({ line }: { line: WaitsLine }) {
  const { target, words } = line
  const body = (
    <span className="block truncate" title={words}>
      {words}
    </span>
  )
  if (target === null) return body
  return (
    <Link to="/needs-you" search={needsFilters.field.item.link(target.id).search} data-keynav="" className={ROW_LINK}>
      {body}
    </Link>
  )
}

/** What waits on him: one line per act, in the read's order, and how many more. It reads and moves no marker. */
export function WaitsOnYou({ now }: { now: number }) {
  const query = shotState(useNeeds())
  const held = usePulse().data?.runway.behindYou.issues ?? 0
  const size = useSizeClass()
  const dense = size !== 'compact'
  const lines = query.data ? waitsLines(query.data) : []
  const { shown, more } = waitsShown(lines, query.data?.counts.yours ?? 0, roomFor(size))
  return (
    <ListCard
      name="pulse-waits"
      title="Needs you"
      info="What needs your answer or your hands, the most blocking first. Held: Issues that wait behind these items."
      label="what needs you"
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
      {held > 0 ? (
        <p data-testid="waits-held" className="px-2 text-xs text-muted-foreground">
          {held === 1 ? '1 Issue is held behind them' : `${held} Issues are held behind them`}
        </p>
      ) : null}
    </ListCard>
  )
}
