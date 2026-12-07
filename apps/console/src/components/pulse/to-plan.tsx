import { shotState } from 'basalt-ui/data'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import { ListCard } from '@/components/pulse/list-card'
import { EMPTY_CAUSE } from '@/lib/next-page'
import { useToPlan } from '@/queries/roadmap'

/** The products to plan, each with the figure that says why and the line that starts a planning session, to copy. */
export function ToPlan() {
  const query = shotState(useToPlan())
  const entries = query.data ?? []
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
        {entries.map((entry) => (
          // a narrow card puts the command under the figure instead of squeezing the sentence
          <li key={entry.product} data-testid="to-plan-line" className="@container min-w-0 px-2 py-1">
            <div className="flex flex-col gap-x-2 @regular:flex-row @regular:items-center">
              <div className="flex min-w-0 grow flex-col">
                <span className="truncate text-sm">{entry.product}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{entry.why}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <code className="font-mono text-xs text-muted-foreground">{entry.start}</code>
                <CopyButton value={entry.start} label={entry.start} size="sm" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </ListCard>
  )
}
