import { openOfCounts } from '@software-factory/contract'
import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { useSizeClass } from 'basalt-ui/page'
import { lazy, Suspense } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { MachinesCard, SubscriptionsCard } from '@/components/pulse/capacity'
import { NeedsBanner, PulseHead } from '@/components/pulse/head'
import { IssueList } from '@/components/pulse/issue-list'
import { LimitCard } from '@/components/pulse/limit'
import { Night } from '@/components/pulse/night'
import { OldestCard } from '@/components/pulse/oldest'
import { PhoneAnswers } from '@/components/pulse/phone'
import { RunwayCard } from '@/components/pulse/runway'
import { ShippedCard } from '@/components/pulse/shipped'
import { WorkCard } from '@/components/pulse/work'
import { FlowSkeleton } from '@/components/skeletons'
import { pulseFilters, pulseSearch } from '@/lib/filters'
import { type FlowFilters, listStateOf, openSplits, originsOf, originWord, projectsOf } from '@/lib/flow'
import { yoursOf } from '@/lib/needs'
import { useNow } from '@/lib/now'
import { pick } from '@/lib/pick-control'
import { useAccounts, useFlow, useMachines, useNeeds, usePulse } from '@/lib/queries'
import { useScreen, useScreenNote } from '@/lib/screen'

// the chart code stays out of the entry: `main.tsx` asks for it beside the Pulse's first data
const PulseChart = lazy(() => import('@/components/pulse/time-chart'))

export const Route = createFileRoute('/')({
  /** `show` lists one Pulse state's Issues; `state`, `project` and `origin` filter the list: `/?show=held` is a view. */
  validateSearch: pulseSearch,
  search: { middlewares: pulseFilters.middlewares },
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
  const [project] = useControl(pulseFilters.field.project)
  const [origin] = useControl(pulseFilters.field.origin)
  const [show] = useControl(pulseFilters.field.show)
  const state = listStateOf(Route.useSearch().state)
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

  const filters: FlowFilters = {
    ...(project ? { project } : {}),
    ...(origin ? { origin } : {}),
    ...(state ? { state } : {}),
  }
  const listed = Boolean(show || state || project || origin)
  // the open Issues behind each option, so the picker says where the work is
  const open = (key: 'repo' | 'origin', values: readonly string[]) => {
    const splits = openSplits(data, key)
    return values.map((value) => ({ value, count: splits[value] ? openOfCounts(splits[value]) : 0 }))
  }
  const projects = projectsOf(data)
  const origins = originsOf(data)
  const controls = filterSlot([
    spec(pulseFilters.field.project, 'Project', {
      as: pick,
      options: [{ value: '', label: 'All' }, ...projects.map((value) => ({ value, label: value }))],
      facets: open('repo', projects),
    }),
    spec(pulseFilters.field.origin, 'Origin', {
      as: pick,
      options: [{ value: '', label: 'All' }, ...origins.map((value) => ({ value, label: originWord(value) }))],
      facets: open('origin', origins),
    }),
  ])
  const items = needs.data ? yoursOf(needs.data.items).toSorted((a, b) => b.ageMs - a.ageMs) : []
  const phone = size === 'compact'
  // six tracks on the desk, two on a tablet: the spans are static classes of the one or the other
  const span = size === 'expanded' ? SPAN.desk : SPAN.tablet

  return (
    <Page fluid>
      <PageHeader title="Pulse" compact {...(listed ? { controls } : {})} />
      <div className="flex flex-col gap-3">
        <NeedsBanner count={needs.data?.counts.yours ?? 0} {...(items[0] ? { oldest: items[0] } : {})} now={now} />
        <PulseHead pulse={pulse} query={pulseQuery} />
        {listed ? (
          <IssueList key={show || state || 'all'} data={data} filters={filters} show={show} pulse={pulse} now={now} />
        ) : null}
        <Night now={now} />
        {phone ? (
          <PhoneAnswers
            // a link inside a sheet that lists a state closes the sheet
            key={show}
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
