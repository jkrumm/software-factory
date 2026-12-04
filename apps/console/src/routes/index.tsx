import { createFileRoute, Link, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { openOfCounts, type FlowModel } from '@software-factory/contract'
import { CheckCircleIcon, MagnifyingGlassIcon, QueueIcon, RocketLaunchIcon } from '@phosphor-icons/react'
import { lazy, Suspense, useState } from 'react'
import { DigestStrip } from '@/components/flow/digest-strip'
import { OverviewBand } from '@/components/overview/band'
import { IssueTable } from '@/components/flow/issue-table'
import { StatCard } from '@/components/kit'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { pick } from '@/lib/pick-control'
import { z } from 'zod'
import {
  cardsOf,
  countsOf,
  defaultSort,
  type FlowFilters,
  flowNote,
  LIST_LABEL,
  listOf,
  listStateOf,
  openSplits,
  originsOf,
  originWord,
  projectsOf,
  type FlowStat,
  type Sort,
  singleProject,
  sortedCards,
  startSort,
  STATE_KEYS,
  statsOf,
} from '@/lib/flow'
import { pulseFilters } from '@/lib/filters'
import { useNow } from '@/lib/now'
import { FlowSkeleton } from '@/components/skeletons'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useFlow, useProjectDigests } from '@/lib/queries'

// the chart code stays out of the entry: `main.tsx` asks for it beside the Overview's first data
const TrendChart = lazy(() => import('@/components/flow/trend-chart'))

export const Route = createFileRoute('/')({
  /** `project` and `origin` filter the list, `state` picks what it lists: `/?project=argo&state=running` is a linkable view. */
  validateSearch: pulseFilters.extend(z.object({ state: z.string().optional() })),
  search: { middlewares: pulseFilters.middlewares },
  component: Overview,
})

const STAT_ICON = {
  notStarted: QueueIcon,
  inWork: RocketLaunchIcon,
  checking: MagnifyingGlassIcon,
  shipped: CheckCircleIcon,
} as const

/** The domain word each card carries an InfoHint for; In work has none of its own yet. */
const STAT_HINT = {
  notStarted: 'not started',
  inWork: undefined,
  checking: 'checking',
  shipped: 'shipped this week',
} as const

/** The four stat cards: factory-wide, each opens the list of the Issues it counts. */
function StatRow({ data, now }: { data: FlowModel; now: number }) {
  return (
    <div
      aria-label="Totals"
      role="group"
      className="-mx-4 mb-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 md:mx-0 md:grid md:grid-cols-2 md:overflow-visible md:px-0 xl:grid-cols-4"
    >
      {statsOf(data, now).map((stat: FlowStat) => (
        <StatCard
          key={stat.key}
          className="w-72 shrink-0 snap-start md:w-auto"
          icon={STAT_ICON[stat.key]}
          title={stat.title}
          hint={STAT_HINT[stat.key]}
          subtitle={stat.subtitle}
          value={stat.value}
          delta={{ value: stat.delta, higherIsBetter: stat.higherIsBetter }}
          sub={stat.sub}
          series={stat.series ? { values: stat.series, labels: stat.labels } : undefined}
          bars={stat.bars}
          barLabels={stat.bars ? stat.labels : undefined}
          xLabels={stat.xLabels}
          footer={stat.footer}
          href={navTarget(linkOptions({ to: '/', search: { state: stat.state } }))}
        />
      ))}
    </div>
  )
}

/**
 * The Issues behind a filter: a heading with their count, a link to the Chain, and the table. With no filter set it is
 * collapsed to its heading and one line saying what opens it. Sorting is the list's own state, reset when the list's
 * state changes.
 */
function FlowList({ data, filters, now }: { data: FlowModel; filters: FlowFilters; now: number }) {
  const [picked, setPicked] = useState<Sort | null>(null)
  const filtered = Boolean(filters.state || filters.project || filters.origin)
  if (!filtered) {
    return (
      <section aria-labelledby="flow-list" data-testid="flow-list" data-collapsed="true" className="mb-4">
        <h2 id="flow-list" className="border-b pb-1.5 text-sm font-medium text-muted-foreground">
          Issues
        </h2>
        <p className="pt-2 text-sm text-muted-foreground">
          Pick a word, a project or an origin to list its Issues here.
        </p>
      </section>
    )
  }
  const cards = listOf(cardsOf(data, filters), filters.state)
  const sort = picked ?? defaultSort(filters.state)
  const rows = sortedCards(cards, sort)
  const project = filters.project ?? singleProject(cards)
  const onSort = (key: Sort['key']) =>
    setPicked(sort.key === key ? { key, direction: sort.direction === 'asc' ? 'desc' : 'asc' } : startSort(key))
  const title = filters.state ? LIST_LABEL[filters.state] : 'Issues'
  return (
    <section aria-labelledby="flow-list" data-testid="flow-list" className="mb-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b pb-1.5">
        <h2 id="flow-list" className="text-sm font-medium text-muted-foreground">
          {title} <span className="tabular-nums">{cards.length}</span>
        </h2>
        {filters.state ? (
          <Link
            to="/"
            search={{ ...filters, state: undefined }}
            className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Show all states
          </Link>
        ) : null}
        <Link
          to="/chain"
          search={project ? { project } : {}}
          className="ml-auto text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          See how these depend
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="px-1 py-3 text-sm text-muted-foreground">No Issue matches this filter.</p>
      ) : (
        <IssueTable label={`${title} Issues`} cards={rows} sort={sort} onSort={onSort} now={now} />
      )}
    </section>
  )
}

/**
 * The home screen: what wants the owner, production, what shipped and the host with the queue's reason on top, then the
 * counts with their trend, the project digests, and the list of Issues a filter opens. It was Flow; `/flow` redirects here.
 */
function Overview() {
  const flow = useFlow()
  const digests = useProjectDigests()
  const { data, error } = flow
  const screen = useScreen(flow)
  const note = useScreenNote(screen, error)
  // the root route validates nothing, so an unknown `state` still reaches here from the raw URL: read it through the guard again
  const [project] = useControl(pulseFilters.field.project)
  const [origin] = useControl(pulseFilters.field.origin)
  const state = listStateOf(Route.useSearch().state)
  const filters: FlowFilters = {
    ...(project ? { project } : {}),
    ...(origin ? { origin } : {}),
    ...(state ? { state } : {}),
  }
  const now = useNow(30_000)

  if (!data)
    return (
      <Page fluid>
        <PageHeader title="Pulse" loading={screen === 'loading'} holdBar={screen === 'loading'} note={note} />
        {screen === 'loading' ? <FlowSkeleton /> : null}
      </Page>
    )

  const everything = countsOf(cardsOf(data))
  if (STATE_KEYS.every((key) => everything[key] === 0)) {
    return (
      <Page fluid>
        <PageHeader title="Pulse" />
        <OverviewBand data={data} now={now} />
        <EmptyState title="Nothing in flight" cause="Issues show here as they are filed and while they move." />
      </Page>
    )
  }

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

  return (
    <Page fluid>
      <PageHeader title="Pulse" note={flowNote(countsOf(cardsOf(data, filters)))} controls={controls} />
      <OverviewBand data={data} now={now} />
      <StatRow data={data} now={now} />
      <Suspense fallback={<Skeleton height={304} className="mb-4" />}>
        <TrendChart />
      </Suspense>
      <DigestStrip digests={digests.data?.projects ?? []} now={now} project={filters.project} />
      <FlowList key={filters.state ?? 'all'} data={data} filters={filters} now={now} />
    </Page>
  )
}
