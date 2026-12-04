import { linkOptions } from '@tanstack/react-router'
import { Board, KanbanCard } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { useState } from 'react'
import { EmptyState } from '@/components/page'
import { seatCode } from '@/components/kit/seat-badge'
import { spanWords } from '@/lib/work-table'
import { reasonLabel, STATE_WORDS, type WorkRow, WORK_STATES, type WorkState } from '@/lib/work'

/**
 * The filtered Issues in columns by state. Read only: the factory moves an Issue, never a drag, so every card is static
 * and the open one is its link (the peek takes a plain click). Composed from `Board` here, not drawn by the table's own
 * board layout, which has no read-only axis (upstream:4853).
 */
export function WorkBoard({ rows, filtered }: { rows: readonly WorkRow[]; filtered: boolean }) {
  const states = WORK_STATES.filter((state) => state !== 'closed' || rows.some((row) => row.state === 'closed'))
  const items = Object.fromEntries(
    WORK_STATES.map((state) => [state, rows.filter((row) => row.state === state)]),
  ) as Record<WorkState, WorkRow[]>
  const [picked, setPicked] = useState<WorkState | null>(null)
  const active = picked ?? states.find((state) => items[state].length > 0) ?? 'running'
  if (rows.length === 0)
    return filtered ? (
      <EmptyState title="No Issue matches" cause="Clear a filter to see the board again." />
    ) : (
      <EmptyState cause="No Issue is open. One shows here when it is filed." />
    )
  return (
    <Board
      label="Issues by state"
      columns={states.map((state) => ({ id: state, label: STATE_WORDS[state] }))}
      items={items}
      active={active}
      onActiveChange={setPicked}
      onMove={() => {}}
      card={(row) => (
        <KanbanCard
          id={row.id}
          title={row.title}
          href={navTarget(linkOptions({ to: '/issues/$id', params: { id: String(row.number) } }))}
          age={spanWords(row.age)}
          meta={[row.reason ? reasonLabel(row.reason) : (row.detail ?? ''), row.project]}
          {...(row.reason && row.detail ? { reason: { text: row.detail } } : {})}
          chips={
            [
              { label: `#${row.number}` },
              ...(row.seat && !row.seat.planned ? [{ label: seatCode(row.seat) }] : []),
            ] as never
          }
          move="static"
        />
      )}
    />
  )
}
