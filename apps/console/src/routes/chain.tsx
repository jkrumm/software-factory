import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { pick } from '@/lib/pick-control'
import { useMemo, useState } from 'react'
import { Schedule } from '@/components/chain/schedule'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { type ChainFilters, chainCounts, chainOf, isolatedNote, projectsOf } from '@/lib/chain'
import { ChainSkeleton } from '@/components/skeletons'
import { chainFilters } from '@/lib/filters'
import { collapseOf, toggled } from '@/lib/chain-collapse'
import { useScreen, useScreenNote } from '@/lib/screen'
import { chainQuery, queryClient, useChain } from '@/lib/queries'

export const Route = createFileRoute('/chain')({
  /** `project` keeps that project's nodes and the nodes they are joined to: `/chain?project=argo` is a linkable view. */
  validateSearch: chainFilters.validateSearch,
  search: { middlewares: chainFilters.middlewares },
  /**
   * The graph is its own chunk, the other screens do not carry them. The loader fetches it (and the chain)
   * ahead of the paint: the router runs it on hover and focus of the rail link, and `main.tsx` preloads the route
   * when the page is idle, so the first paint finds the graph's code already evaluated.
   */
  loader: () => {
    void queryClient.prefetchQuery(chainQuery)
    return import('@/components/chain/graph')
  },
  component: Chain,
})

function Chain() {
  const chain = useChain()
  const { data, error } = chain
  const screen = useScreen(chain)
  const screenNote = useScreenNote(screen, error)
  const [project] = useControl(chainFilters.field.project)
  const filters = useMemo<ChainFilters>(() => (project ? { project } : {}), [project])
  const { default: ChainGraph } = Route.useLoaderData()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const open = (id: string) => setExpanded((now) => toggled(now, id))
  const whole = useMemo(() => (data ? chainOf(data, filters) : null), [data, filters])
  const view = useMemo(() => (whole ? collapseOf(whole, expanded) : null), [whole, expanded])

  if (!data || !whole || !view)
    return (
      <Page full>
        <PageHeader
          title="Work"
          compact
          loading={screen === 'loading'}
          holdBar={screen === 'loading'}
          note={screenNote}
        />
        {screen === 'loading' ? <ChainSkeleton /> : null}
      </Page>
    )

  const projects = [...new Set([...projectsOf(data), ...(filters.project ? [filters.project] : [])])].sort()
  const counts = chainCounts(data)
  const waiting = whole.edges.filter((edge) => !edge.closed).length
  const scheduled = data.nodes.filter((node) => node.notBefore && (!filters.project || node.repo === filters.project))
  const isolated = filters.project ? (counts.projects[filters.project]?.isolated ?? 0) : counts.isolated
  const folded =
    view.groups.length > 0
      ? `. ${view.folded} of ${whole.nodes.length} nodes are folded into ${view.groups.length} groups`
      : ''
  const note = `${waiting} blocked, ${whole.edges.length - waiting} done${folded}${isolated > 0 ? `. ${isolatedNote(isolated)}` : ''}`

  const controls = filterSlot([
    spec(chainFilters.field.project, 'Project', {
      as: pick,
      options: [{ value: '', label: 'All' }, ...projects.map((repo) => ({ value: repo, label: repo }))],
      // the Issues and plan rows of a project drawn in the chain, in any state: not the ready count
      facets: projects.map((repo) => ({ value: repo, count: counts.projects[repo]?.drawn ?? 0 })),
    }),
  ])

  return (
    <Page full>
      <PageHeader title="Work" note={note} compact controls={controls} />
      {expanded.size > 0 || view.groups.length > 0 ? (
        <div className="mb-3 flex min-h-7 items-center gap-3 text-sm text-muted-foreground">
          {expanded.size === 0 ? <span>Groups open on a click</span> : null}
          {expanded.size > 0 ? (
            <>
              <span>
                {expanded.size} {expanded.size === 1 ? 'group is' : 'groups are'} open
              </span>
              <button
                type="button"
                className="h-7 rounded-lg bg-accent px-2.5 text-xs text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => setExpanded(new Set())}
              >
                Fold all
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {whole.edges.length === 0 ? (
        <EmptyState
          title="No dependencies"
          cause={
            filters.project
              ? `${filters.project} has no Issue or plan row that waits or is waited for.`
              : 'Issues and plan rows that wait for another show here, blocker to dependent.'
          }
        />
      ) : (
        <ChainGraph key={filters.project ?? ''} view={view} onOpen={open} />
      )}
      {scheduled.length > 0 ? <Schedule nodes={scheduled} /> : null}
    </Page>
  )
}
