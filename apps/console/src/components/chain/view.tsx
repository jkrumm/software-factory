import { Loading } from '@/components/loading'
import type { ChainModel } from '@software-factory/contract'
import { EmptyState } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Schedule } from '@/components/chain/schedule'
import { SeatLegend } from '@/components/work/seat-legend'
import { chainOf, isolatedNote } from '@/lib/chain'
import { collapseOf, toggled } from '@/lib/chain-collapse'

// the graph is its own chunk: the list and the board do not carry it
const ChainGraph = lazy(() => import('@/components/chain/graph'))

/** Who waits on whom among the Issues and plan rows, and under it the rows that wait for a date. */
export function WorkChain({ data }: { data: Pick<ChainModel, 'nodes' | 'edges'> }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const open = (id: string) => setExpanded((now) => toggled(now, id))
  const whole = useMemo(() => chainOf(data), [data])
  const view = useMemo(() => collapseOf(whole, expanded), [whole, expanded])

  const waiting = whole.edges.filter((edge) => !edge.closed).length
  const scheduled = data.nodes.filter((node) => node.notBefore)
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
        <EmptyState tier="line" cause="Issues and plan rows that wait for another show here, blocker to dependent." />
      ) : (
        <Suspense fallback={<Loading what="the chain" rows={12} />}>
          <ChainGraph view={view} onOpen={open} />
        </Suspense>
      )}
      {scheduled.length > 0 ? <Schedule nodes={scheduled} /> : null}
    </div>
  )
}
