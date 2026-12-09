import { useIsRestoring } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useSizeClass } from 'basalt-ui/page'
import { Page, PageHeader } from '@/components/page'
import { Headline } from '@/components/pulse/head'
import { Counts } from '@/components/pulse/counts'
import { Roadmap } from '@/components/pulse/roadmap'
import { ToRead } from '@/components/pulse/to-read'
import { WaitsOnYou } from '@/components/pulse/waits-on-you'
import { pulseFilters, pulseSearch } from '@/lib/filters'
import { useNow } from '@/lib/now'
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
 * The home screen: where each plan stands, what waits on him and what is new to read. The window class picks the
 * composition (`docs/design/pulse.md`): the desk puts the roadmap left of his two lists; the tablet and the phone put
 * Waits on you and To read above the roadmap. Every block reads and refreshes on its own; the page writes nothing and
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

  const header = (
    <>
      <PageHeader title="Pulse" compact {...(note ? { note } : {})} />
      <div className="pb-2">
        <Headline pulse={pulseQuery.data} query={pulseQuery} />
      </div>
      <div className="pb-3">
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
          <Roadmap now={now} />
        </div>
      </Page>
    )

  return (
    <Page fluid>
      {header}
      {desk ? (
        <div className="grid grid-cols-7 items-start gap-3">
          <div data-testid="pulse-main" className="col-span-5 min-w-0">
            <Roadmap now={now} />
          </div>
          <div data-testid="pulse-lists" className="col-span-2 flex min-w-0 flex-col gap-3">
            <WaitsOnYou now={now} />
            <ToRead now={now} />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 items-start gap-3">
            <WaitsOnYou now={now} />
            <ToRead now={now} />
          </div>
          <Roadmap now={now} />
        </div>
      )}
    </Page>
  )
}
