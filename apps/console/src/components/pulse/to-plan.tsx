import { shotState } from 'basalt-ui/data'
import { Button } from 'basalt-ui/ui/button'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import { useState } from 'react'
import { ListCard } from '@/components/pulse/list-card'
import { EMPTY_CAUSE } from '@/lib/next-page'
import { useToPlan } from '@/queries/roadmap'

/** The lines shown before "Show more", so the card does not push the page past one screen. */
const SHOWN = 3

/** The products to plan, each with the figure that says why and the line that starts a planning session, to copy. */
export function ToPlan() {
  const query = shotState(useToPlan())
  const entries = query.data ?? []
  const [all, setAll] = useState(false)
  const shown = all ? entries : entries.slice(0, SHOWN)
  const more = entries.length - SHOWN
  return (
    <ListCard
      name="pulse-to-plan"
      title="To plan"
      info="The products that run dry or have no open plan row. Copy the line into your own session: the Console starts none."
      query={query}
      empty={entries.length === 0}
      cause={EMPTY_CAUSE.toPlan}
      height={92}
    >
      <ul className="flex flex-col">
        {shown.map((entry) => (
          <li key={entry.product} data-testid="to-plan-line" className="flex min-w-0 flex-col px-2 py-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 grow truncate text-sm">{entry.product}</span>
              <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">{entry.start}</code>
              <CopyButton value={entry.start} label={entry.start} size="sm" />
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">{entry.why}</span>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <Button variant="ghost" size="sm" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${more} more`}
        </Button>
      ) : null}
    </ListCard>
  )
}
