import type { ChainModel } from '@software-factory/contract'
import { QueryState } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Schedule } from '@/components/chain/schedule'
import { SeatLegend } from '@/components/work/seat-legend'
import { EmptyState } from '@/components/page'
import { ChainSkeleton } from '@/components/skeletons'
import { chainOf, type ChainFilters, isolatedNote } from '@/lib/chain'
import { collapseOf, toggled } from '@/lib/chain-collapse'
import type { WorkState } from '@/lib/work'

// the graph is its own chunk: the list and the board do not carry it
const ChainGraph = lazy(() => import('@/components/chain/graph'))

/**
 * Who waits on whom among the Issues and plan rows the list's filters keep (`filters.own`), with the nodes they are
 * joined to, and under it the rows that wait for a date.
 */
export function WorkChain({
  data,
  filters,
  states,
  failed,
}: {
  data: Pick<ChainModel, 'nodes' | 'edges'> | undefined
  filters: ChainFilters
  states: ReadonlyMap<string, WorkState>
  /** a read the chain is drawn from failed with nothing cached */
  failed?: { message: string; retry: () => void } | undefined
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const open = (id: string) => setExpanded((now) => toggled(now, id))
  const whole = useMemo(() => (data ? chainOf(data, filters) : null), [data, filters])
  const view = useMemo(() => (whole ? collapseOf(whole, expanded) : null), [whole, expanded])
  if (failed)
    return (
      <QueryState
        label="the chain"
        phase={{
          tag: 'error',
          message: failed.message,
          retry: failed.retry,
        }}
      />
    )
  if (!data || !whole || !view) return <ChainSkeleton />

  const waiting = whole.edges.filter((edge) => !edge.closed).length
  const scheduled = data.nodes.filter((node) => node.notBefore && (!filters.own || filters.own(node)))
  const folded =
    view.groups.length > 0
      ? `. ${view.folded} of ${whole.nodes.length} nodes are folded into ${view.groups.length} groups`
      : ''
  const note = `${waiting} links block, ${whole.edges.length - waiting} done${folded}${whole.isolated > 0 ? `. ${isolatedNote(whole.isolated)}` : ''}`

  return (
    // relative: the schedule's visually hidden table is absolute, and without a positioned parent it lengthens the document
    <div data-shot="work-chain" className="relative flex min-w-0 flex-1 flex-col gap-3">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
        <span data-testid="chain-note">{note}</span>
        <SeatLegend rows={view.nodes} />
        {expanded.size > 0 ? (
          <>
            <span>
              {expanded.size} {expanded.size === 1 ? 'group is' : 'groups are'} open
            </span>
            <Button variant="ghost" size="sm" onClick={() => setExpanded(new Set())}>
              Fold all
            </Button>
          </>
        ) : view.groups.length > 0 ? (
          <span>Groups open on a click</span>
        ) : null}
      </div>
      {whole.edges.length === 0 ? (
        <EmptyState
          title="No dependencies"
          cause={
            filters.own
              ? 'No Issue or plan row of this filter waits or is waited for.'
              : 'Issues and plan rows that wait for another show here, blocker to dependent.'
          }
        />
      ) : (
        <Suspense fallback={<ChainSkeleton />}>
          <ChainGraph view={view} states={states} onOpen={open} />
        </Suspense>
      )}
      {scheduled.length > 0 ? <Schedule nodes={scheduled} /> : null}
    </div>
  )
}
