import { useIsRestoring } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useSizeClass } from 'basalt-ui/page'
import { Page, PageHeader } from '@/components/page'
import { Activity } from '@/components/pulse/activity'
import { Building } from '@/components/pulse/building'
import { Done } from '@/components/pulse/done'
import { Later } from '@/components/pulse/later'
import { Paused } from '@/components/pulse/paused'
import { Runway } from '@/components/pulse/runway'
import { WaitsOnYou } from '@/components/pulse/waits-on-you'
import { pulseFilters, pulseSearch } from '@/lib/filters'
import { useNow } from 'basalt-ui'
import { useScreen, useScreenNote } from '@/lib/screen'
import { workSearchOf } from '@/lib/work'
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
 * The home screen, the factory at a glance (`docs/design/pulse.md`): five blocks: Activity (what happened over time), Runway (how long the work lasts, overall and per project), Building (the
 * plans a lead still builds), Done (the plans built or finished) and Later (the plans waiting in git), with what needs
 * him beside them. The window class picks
 * the composition: the desk puts Activity, Building, Done and Later on the left and Runway over his list on the right; the tablet
 * and the phone stack them, his list first. Every block reads and refreshes on its own; the page writes nothing.
 */
function Pulse() {
  const pulseQuery = usePulse()
  const screen = useScreen(pulseQuery)
  const note = useScreenNote(screen, pulseQuery.error)
  const now = useNow(30_000)
  const size = useSizeClass()
  // while the snapshot is restored no query has run: a block mounted then would read a query that is neither loading nor loaded
  const restoring = useIsRestoring()

  const header = <PageHeader title="Pulse" compact {...(note ? { note } : {})} />

  if (restoring) return <Page fluid>{header}</Page>

  if (size !== 'expanded')
    return (
      <Page fluid>
        {header}
        <div className="flex flex-col gap-3">
          <Paused />
          <WaitsOnYou now={now} />
          <Runway />
          <Activity />
          <Building now={now} />
          <Done now={now} />
          <Later />
        </div>
      </Page>
    )

  return (
    <Page fluid>
      {header}
      <div className="flex flex-col gap-3">
        <Paused />
        <div className="grid grid-cols-12 items-start gap-3">
          <div data-testid="pulse-main" className="col-span-6 flex min-w-0 flex-col gap-3">
            <Activity />
            <Building now={now} />
            <Done now={now} />
            <Later />
          </div>
          <div data-testid="pulse-lists" className="col-span-6 flex min-w-0 flex-col gap-3">
            <Runway />
            <WaitsOnYou now={now} />
          </div>
        </div>
      </div>
    </Page>
  )
}
