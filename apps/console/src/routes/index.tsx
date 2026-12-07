import { createFileRoute, redirect } from '@tanstack/react-router'
import { CardGrid } from 'basalt-ui/page'
import { lazy, Suspense } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { Board } from '@/components/pulse/board'
import { MachinesCard, SubscriptionsCard } from '@/components/pulse/capacity'
import { DoneCard } from '@/components/pulse/done'
import { NeedsBanner, PulseHead } from '@/components/pulse/head'
import { NextForYou } from '@/components/pulse/next'
import { OpenForYou } from '@/components/pulse/open-for-you'
import { ToPlan } from '@/components/pulse/to-plan'
import { LimitCard } from '@/components/pulse/limit'
import { Night } from '@/components/pulse/night'
import { OldestCard } from '@/components/pulse/oldest'
import { PhoneAnswers } from '@/components/pulse/phone'
import { RunwayCard } from '@/components/pulse/runway'
import { ShippedCard } from '@/components/pulse/shipped'
import { WorkCard } from '@/components/pulse/work'
import { FlowSkeleton } from '@/components/skeletons'
import { pulseFilters, pulseSearch } from '@/lib/filters'
import { yoursOf } from '@/lib/needs'
import { useNow } from '@/lib/now'
import { useAccounts, useMachines } from '@/queries/figures'
import { useFlow } from '@/queries/work'
import { useNeeds } from '@/queries/needs'
import { usePulse } from '@/queries/pulse'
import { useScreen, useScreenNote } from '@/lib/screen'
import { workSearchOf } from '@/lib/work'

// the chart code stays out of the entry: `main.tsx` asks for it beside the Pulse's first data
const PulseChart = lazy(() => import('@/components/pulse/time-chart'))

export const Route = createFileRoute('/')({
  /** The Pulse has no list of open Issues: an old `show`, `state`, `project` or `origin` address is a view of Work. */
  validateSearch: pulseSearch,
  search: { middlewares: pulseFilters.middlewares },
  beforeLoad: ({ search }) => {
    const target = workSearchOf(search)
    if (target) throw redirect({ to: '/work', search: target as never, replace: true })
  },
  component: Pulse,
})

/**
 * The home screen: is it running well, what runs and waits on what, what limits it, how long the queue lasts, what ships
 * and what capacity is left. The answers are rows of cards that take their columns from the page's own width; a page too
 * narrow for cards (the phone) is one screen of sentences instead.
 */
function Pulse() {
  const flowQuery = useFlow()
  const pulseQuery = usePulse()
  const needs = useNeeds()
  const accountsQuery = useAccounts()
  const machinesQuery = useMachines()
  const screen = useScreen(flowQuery)
  const note = useScreenNote(screen, flowQuery.error)
  const now = useNow(30_000)
  const data = flowQuery.data
  const pulse = pulseQuery.data

  if (!data)
    return (
      <Page fluid>
        <PageHeader title="Pulse" loading={screen === 'loading'} note={note} />
        {screen === 'loading' ? <FlowSkeleton /> : null}
      </Page>
    )

  if (data.closedRecently.length === 0 && Object.values(data.states).every((column) => column.count === 0)) {
    return (
      <Page fluid>
        <PageHeader title="Pulse" />
        <EmptyState title="Nothing in flight" cause="Issues show here as they are filed and while they move." />
      </Page>
    )
  }

  const items = needs.data ? yoursOf(needs.data.items).toSorted((a, b) => b.ageMs - a.ageMs) : []

  return (
    <Page fluid>
      <PageHeader title="Pulse" compact />
      <div className="flex flex-col gap-3">
        <NeedsBanner count={needs.data?.counts.yours ?? 0} {...(items[0] ? { oldest: items[0] } : {})} now={now} />
        <PulseHead pulse={pulse} query={pulseQuery} />
        <Night now={now} />
        <div className="@regular:hidden">
          <PhoneAnswers
            pulse={pulse}
            flow={data}
            accounts={accountsQuery.data}
            machines={machinesQuery.data}
            pulseQuery={pulseQuery}
            flowQuery={flowQuery}
            accountsQuery={accountsQuery}
            machinesQuery={machinesQuery}
            now={now}
          />
        </div>
        <div data-testid="pulse-answers" className="hidden flex-col gap-3 @regular:flex">
          <CardGrid min="regular">
            <WorkCard pulse={pulse} query={pulseQuery} />
            <OldestCard pulse={pulse} flow={data} query={pulseQuery} now={now} />
          </CardGrid>
          <CardGrid>
            <LimitCard pulse={pulse} query={pulseQuery} />
            <RunwayCard pulse={pulse} query={pulseQuery} />
            <ShippedCard pulse={pulse} flow={data} query={pulseQuery} />
          </CardGrid>
          <CardGrid min="regular">
            <SubscriptionsCard view={accountsQuery.data} query={accountsQuery} now={new Date(now)} />
            <MachinesCard view={machinesQuery.data} query={machinesQuery} />
          </CardGrid>
        </div>
        {/* the board, and beside it from a wide page the three lists he acts on */}
        <div className="grid items-start gap-3 @wide:grid-cols-3">
          <div className="min-w-0 @wide:col-span-2">
            <Board />
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <NextForYou now={now} />
            <ToPlan />
            <OpenForYou />
          </div>
        </div>
        <DoneCard now={now} />
        <Suspense fallback={<Skeleton height={304} />}>
          <PulseChart flow={data} query={flowQuery} />
        </Suspense>
      </div>
    </Page>
  )
}
