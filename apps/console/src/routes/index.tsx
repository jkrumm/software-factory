import { ListChecksIcon } from '@phosphor-icons/react'
import { useIsRestoring } from '@tanstack/react-query'
import { createFileRoute, linkOptions, redirect } from '@tanstack/react-router'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Page, PageHeader } from '@/components/page'
import { Headline } from '@/components/pulse/head'
import { Counts } from '@/components/pulse/counts'
import { Building } from '@/components/pulse/building'
import { Runway } from '@/components/pulse/runway'
import { ToRead } from '@/components/pulse/to-read'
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
 * The home screen: how long the queued work lasts, what is being built and where each plan stands, what waits on him and what is new to read. The
 * window class picks the composition (`docs/design/pulse.md`): the desk puts the plans left of the runway and his two
 * lists, the runway on top of them; the tablet puts the lists above the roadmap and the runway under it, so every plan's
 * state stays above the fold; the phone puts the runway under the lists. Every block reads and refreshes on its own; the page writes nothing and
 * reads no marker.
 */
function Pulse() {
  const pulseQuery = usePulse()
  const screen = useScreen(pulseQuery)
  const note = useScreenNote(screen, pulseQuery.error)
  const now = useNow(30_000)
  const size = useSizeClass()
  const desk = size === 'expanded'
  // while the snapshot is restored no query has run: a block mounted then would read a query that is neither loading nor loaded
  const restoring = useIsRestoring()
  const artifacts = useWhereWeStandList().data
  const standing = artifacts ? whereWeStandOf(artifacts) : null
  // The page draws no band without the action. The tablet keeps every plan on one screen, so its band's height comes out of
  // the header's gaps and the one above the roadmap (`docs/design/pulse.md`).
  const tight = standing !== null && size === 'medium'

  const header = (
    <>
      <PageHeader
        title="Pulse"
        compact
        tight={tight}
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
      <div className={tight ? 'pb-0' : 'pb-2'}>
        <Headline pulse={pulseQuery.data} query={pulseQuery} />
      </div>
      <div className={tight ? 'pb-1' : 'pb-3'}>
        <Counts />
      </div>
    </>
  )

  if (restoring) return <Page fluid>{header}</Page>

  if (size === 'compact')
    return (
      <Page fluid>
        {header}
        <div className="flex flex-col gap-3">
          <WaitsOnYou now={now} />
          <ToRead now={now} />
          <Runway now={now} />
          <Building now={now} />
        </div>
      </Page>
    )

  return (
    <Page fluid>
      {header}
      {desk ? (
        <div className="grid grid-cols-11 items-start gap-3">
          <div data-testid="pulse-main" className="col-span-6 min-w-0">
            <Building now={now} />
          </div>
          <div data-testid="pulse-lists" className="col-span-5 flex min-w-0 flex-col gap-3">
            <Runway now={now} />
            <WaitsOnYou now={now} />
            <ToRead now={now} />
          </div>
        </div>
      ) : (
        <div className={tight ? 'flex flex-col gap-2' : 'flex flex-col gap-3'}>
          <div className="grid grid-cols-2 items-start gap-3">
            <WaitsOnYou now={now} />
            <ToRead now={now} />
          </div>
          <Building now={now} />
          <Runway now={now} />
        </div>
      )}
    </Page>
  )
}
