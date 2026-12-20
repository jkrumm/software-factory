import { shotState } from 'basalt-ui/data'
import { Section as PageSection } from 'basalt-ui/page'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { PanelTable } from '@/components/factory/targets'
import { isFailed, LoadFailed } from '@/components/pulse/list-card'
import { EmptyState } from '@/components/page'
import { Skeleton } from '@/components/kit/skeleton'
import { type AgentLine, agentsView } from '@/lib/agents-page'
import { useAgents } from '@/queries/agents'

const hinted = (word: string, label: string) => (
  <Tooltip label={label}>
    <span>{word}</span>
  </Tooltip>
)

const HEADS = [
  'Agent',
  'Filed',
  'Shipped',
  'Dropped',
  hinted('Still open', 'Filed and not yet closed.'),
  hinted('Noise', 'Closed dropped or cancelled, or flat or worse once its figure was read, over what it closed.'),
  hinted('Owner acts', "The owner's notes, wakes, cancels, reopens, Decisions, Errands and verdicts on what it filed."),
  'Cost',
]
const ROW_HEAD = 'px-2 py-2 text-left font-medium @regular:px-4'
const CELL = 'px-2 py-2 text-right tabular-nums @regular:px-4'

const INFO =
  'Each loop and team member over the last 14 days: what it filed, what became of it, and what it cost the owner and the lead sessions. Noise is dropped, cancelled, or flat or worse once its figure was read.'

/** What a dash in the table means, said under it when one is there. */
function dashNote(rows: readonly AgentLine[]): string | null {
  const noise = rows.some((line) => line.noise === '–')
  const cost = rows.some((line) => line.cost === '–')
  if (noise && cost) return 'A dash in Noise: nothing it filed has closed yet. In Cost: the price could not be read.'
  if (noise) return 'A dash in Noise: nothing it filed has closed yet.'
  if (cost) return 'A dash in Cost: the price could not be read.'
  return null
}

function Row({ line }: { line: AgentLine }) {
  return (
    <tr data-testid="factory-agent" className="border-t">
      <th scope="row" className={ROW_HEAD}>
        {line.name}
      </th>
      <td className={CELL}>{line.filed}</td>
      <td className={CELL}>{line.shipped}</td>
      <td className={CELL}>{line.dropped}</td>
      <td className={CELL}>{line.open}</td>
      <td className={CELL}>
        <Tooltip label={line.noiseHint}>
          <span>{line.noise}</span>
        </Tooltip>
      </td>
      <td className={CELL}>{line.ownerActs}</td>
      <td className={CELL}>
        {line.costHint === null ? (
          line.cost
        ) : (
          <Tooltip label={line.costHint}>
            <span>{line.cost}</span>
          </Tooltip>
        )}
      </td>
    </tr>
  )
}

/**
 * What each loop and team member filed over the read's window and what became of it: one row per agent that filed, the
 * quiet ones in one line under the table. The figures are the owner's to judge, so no row says keep, cut or tune.
 */
export function AgentsSection() {
  const query = shotState(useAgents())
  const view = query.data ? agentsView(query.data) : null
  return (
    <PageSection
      title="Agents"
      {...(view ? { summary: `${view.filed} filed, ${view.shipped} shipped in ${view.days} days` } : {})}
      info={INFO}
    >
      {view ? (
        view.rows.length === 0 && view.quiet.length === 0 ? (
          <EmptyState title="No agents" cause="The server names no loop or team member." />
        ) : (
          <div className="grid min-w-0 gap-2" data-testid="factory-agents" data-shot="factory-agents">
            {view.rows.length > 0 ? (
              <PanelTable caption="Agents over the last 14 days" heads={HEADS}>
                {view.rows.map((line) => (
                  <Row key={line.agent} line={line} />
                ))}
              </PanelTable>
            ) : null}
            {dashNote(view.rows) ? <p className="text-sm text-muted-foreground">{dashNote(view.rows)}</p> : null}
            {view.quiet.length > 0 ? (
              <p className="text-sm text-muted-foreground">Filed nothing: {view.quiet.join(', ')}</p>
            ) : null}
          </div>
        )
      ) : isFailed(query) ? (
        <LoadFailed query={query} label="the agents" />
      ) : (
        <Skeleton height={200} />
      )}
    </PageSection>
  )
}
