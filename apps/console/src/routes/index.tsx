import { createFileRoute, redirect } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { useSizeClass } from 'basalt-ui/page'
import { lazy, Suspense } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { MachinesCard, SubscriptionsCard } from '@/components/pulse/capacity'
import { NeedsBanner, PulseHead } from '@/components/pulse/head'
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
  /** The Pulse lists no Issues: an old `show`, `state`, `project` or `origin` address is a view of Work. */
  validateSearch: pulseSearch,
  search: { middlewares: pulseFilters.middlewares },
  beforeLoad: ({ search }) => {
    const target = workSearchOf(search)
    if (target) throw redirect({ to: '/work', search: target as never, replace: true })
  },
  component: Pulse,
})

/** Where each part sits: the work bar wide, the three answers in one row, the capacity side by side. */
const SPAN = {
  desk: {
    grid: 'grid-cols-6',
    work: 'grid min-w-0 col-span-3',
    oldest: 'grid min-w-0 col-span-3',
    one: 'grid min-w-0 col-span-2',
    half: 'grid min-w-0 col-span-3',
    last: 'grid min-w-0 col-span-3',
  },
  tablet: {
    grid: 'grid-cols-2',
    work: 'grid min-w-0 col-span-2',
    oldest: 'grid min-w-0',
    one: 'grid min-w-0',
    half: 'grid min-w-0',
    last: 'grid min-w-0',
  },
} as const

/**
 * The home screen: is it running well, what runs and waits on what, what limits it, how long the queue lasts, what ships
 * and what capacity is left, side by side on the desk, two columns on a tablet and one screen of sentences on the phone.
 */
function Pulse() {
  const flowQuery = useFlow()
  const pulseQuery = usePulse()
  const needs = useNeeds()
  const accountsQuery = useAccounts()
  const machinesQuery = useMachines()
  const screen = useScreen(flowQuery)
  const note = useScreenNote(screen, flowQuery.error)
  const size = useSizeClass()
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
  const phone = size === 'compact'
  // six tracks on the desk, two on a tablet: the spans are static classes of the one or the other
  const span = size === 'expanded' ? SPAN.desk : SPAN.tablet

  return (
    <Page fluid>
      <PageHeader title="Pulse" compact />
      <div className="flex flex-col gap-3">
        <NeedsBanner count={needs.data?.counts.yours ?? 0} {...(items[0] ? { oldest: items[0] } : {})} now={now} />
        <PulseHead pulse={pulse} query={pulseQuery} />
        <Night now={now} />
        {phone ? (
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
        ) : (
          <div data-testid="pulse-answers" className={cn('grid gap-3', span.grid)}>
            <div className={span.work}>
              <WorkCard pulse={pulse} query={pulseQuery} />
            </div>
            <div className={span.oldest}>
              <OldestCard pulse={pulse} flow={data} query={pulseQuery} now={now} />
            </div>
            <div className={span.one}>
              <LimitCard pulse={pulse} query={pulseQuery} />
            </div>
            <div className={span.one}>
              <RunwayCard pulse={pulse} query={pulseQuery} />
            </div>
            <div className={span.one}>
              <ShippedCard pulse={pulse} flow={data} query={pulseQuery} />
            </div>
            <div className={span.half}>
              <SubscriptionsCard view={accountsQuery.data} query={accountsQuery} now={new Date(now)} />
            </div>
            <div className={span.last}>
              <MachinesCard view={machinesQuery.data} query={machinesQuery} />
            </div>
          </div>
        )}
        <Suspense fallback={<Skeleton height={304} />}>
          <PulseChart flow={data} query={flowQuery} />
        </Suspense>
      </div>
    </Page>
  )
}
