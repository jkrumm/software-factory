import { ListChecksIcon } from '@phosphor-icons/react'
import { useIsRestoring } from '@tanstack/react-query'
import { createFileRoute, linkOptions, redirect } from '@tanstack/react-router'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Page, PageHeader } from '@/components/page'
import { Activity } from '@/components/pulse/activity'
import { Building } from '@/components/pulse/building'
import { PlanMore } from '@/components/pulse/plan-more'
import { Runway } from '@/components/pulse/runway'
import { StatusStrip } from '@/components/pulse/strip'
import { WaitsOnYou } from '@/components/pulse/waits-on-you'
import { pulseFilters, pulseSearch } from '@/lib/filters'
import { useNow } from '@/lib/now'
import { useScreen, useScreenNote } from '@/lib/screen'
import { whereWeStandOf } from '@/lib/where-we-stand'
import { workSearchOf } from '@/lib/work'
import { useWhereWeStandList } from '@/queries/palette'
import { usePulse } from '@/queries/pulse'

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
 * The home screen, the factory at a glance (`docs/design/pulse.md`): the one act it asks of him when the work runs low, four
 * figures against their bases, what happened over time, what is being built, how long each project's work lasts and what
 * needs him. The window class picks the composition: the desk puts the activity chart over the plans on the left and the
 * runway table over his list on the right; the tablet and the phone stack them, his list first. Every block reads and
 * refreshes on its own; the page writes nothing and reads no marker.
 */
function Pulse() {
  const pulseQuery = usePulse()
  const screen = useScreen(pulseQuery)
  const note = useScreenNote(screen, pulseQuery.error)
  const now = useNow(30_000)
  const size = useSizeClass()
  // while the snapshot is restored no query has run: a block mounted then would read a query that is neither loading nor loaded
  const restoring = useIsRestoring()
  const artifacts = useWhereWeStandList().data
  const standing = artifacts ? whereWeStandOf(artifacts) : null

  const header = (
    <>
      <PageHeader
        title="Pulse"
        compact
        {...(note ? { note } : {})}
        {...(standing
          ? {
              actions: [
                {
                  id: 'where-we-stand',
                  label: 'Where we stand',
                  icon: ListChecksIcon,
                  // else basalt folds it behind "More actions" on the phone, and the link is found by nobody
                  mobile: 'bar',
                  href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: standing } })),
                },
              ] as const,
            }
          : {})}
      />
    </>
  )

  if (restoring) return <Page fluid>{header}</Page>

  const top = (
    <>
      <PlanMore />
      <StatusStrip now={now} />
    </>
  )

  if (size !== 'expanded')
    return (
      <Page fluid>
        {header}
        <div className="flex flex-col gap-3">
          {top}
          <WaitsOnYou now={now} />
          {size === 'compact' ? <Runway /> : <Activity />}
          <Building now={now} />
          {size === 'compact' ? <Activity /> : <Runway />}
        </div>
      </Page>
    )

  return (
    <Page fluid>
      {header}
      <div className="flex flex-col gap-3">
        {top}
        <div className="grid grid-cols-12 items-start gap-3">
          <div data-testid="pulse-main" className="col-span-7 flex min-w-0 flex-col gap-3">
            <Activity />
            <Building now={now} />
          </div>
          <div data-testid="pulse-lists" className="col-span-5 flex min-w-0 flex-col gap-3">
            <Runway />
            <WaitsOnYou now={now} />
          </div>
        </div>
      </div>
    </Page>
  )
}
