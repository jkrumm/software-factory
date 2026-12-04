import type { FlowModel, PulseModel, PulseState } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Section } from 'basalt-ui/page'
import { useState } from 'react'
import { IssueTable } from '@/components/flow/issue-table'
import { chainFilters } from '@/lib/filters'
import {
  cardsOf,
  defaultSort,
  type FlowFilters,
  LIST_LABEL,
  listOf,
  singleProject,
  type Sort,
  sortedCards,
  startSort,
} from '@/lib/flow'
import { STATE_WORD } from '@/lib/pulse-page'

const LINK = 'text-muted-foreground underline underline-offset-4 hover:text-foreground'

/**
 * The Issues behind a filter: a Pulse state, a count, a project or an origin. A heading with their count, a link to the
 * Chain, and the table. Sorting is the list's own state, reset when the filter changes.
 */
export function IssueList({
  data,
  filters,
  show,
  pulse,
  now,
}: {
  data: FlowModel
  filters: FlowFilters
  show: PulseState | ''
  pulse?: PulseModel
  now: number
}) {
  const [picked, setPicked] = useState<Sort | null>(null)
  // which Issues a Pulse state holds is the pulse read's to say; until it answers, the head shows its phase
  if (show && !pulse) return null
  const listed = listOf(cardsOf(data, filters), filters.state)
  const ids = show && pulse ? new Set(pulse.states[show].issues) : null
  const cards = show ? listed.filter((card) => ids?.has(`issue_${card.number}`)) : listed
  const sort = picked ?? defaultSort(filters.state)
  const rows = sortedCards(cards, sort)
  const project = filters.project ?? singleProject(cards)
  const onSort = (key: Sort['key']) =>
    setPicked(sort.key === key ? { key, direction: sort.direction === 'asc' ? 'desc' : 'asc' } : startSort(key))
  const word = show ? STATE_WORD[show] : filters.state ? LIST_LABEL[filters.state] : null
  const title = word ? `${word} Issues` : 'Issues'
  return (
    <div data-testid="flow-list">
      <Section title={title} summary={`${cards.length}`}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <Link to="/" className={LINK}>
              Close the list
            </Link>
            <Link to="/chain" {...chainFilters.field.project.link(project ?? '')} className={LINK}>
              See how these depend
            </Link>
          </div>
          {rows.length === 0 ? (
            <p className="px-1 py-3 text-sm text-muted-foreground">No Issue matches this filter.</p>
          ) : (
            <IssueTable label={title} cards={rows} sort={sort} onSort={onSort} now={now} />
          )}
        </div>
      </Section>
    </div>
  )
}
