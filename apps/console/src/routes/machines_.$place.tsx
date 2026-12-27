import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { PageStamp } from '@/components/overview/part'
import { PlacePage } from '@/components/overview/place-page'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useConnection } from '@/lib/connection'
import { machinesFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import { usePlaceReading } from '@/queries/now'

export const Route = createFileRoute('/machines_/$place')({
  validateSearch: machinesFilters.validateSearch,
  search: { middlewares: machinesFilters.middlewares },
  component: PlaceRoute,
})

const [, , , , , ROOM] = ROOMS

/** One place of the Machines room. */
function PlaceRoute() {
  const { place } = Route.useParams()
  const { reading, note } = usePlaceReading(place)
  const [at, setAt] = useControl(machinesFilters.field.at)
  const { label } = useConnection()
  return (
    <Page fluid>
      <PageHeader title={ROOM.name} {...(note ? { note } : {})} />
      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} at={at} />
          <PageStamp reading={reading} way={label} />
        </div>
        <PlacePage reading={reading} address={place} at={at} onAt={setAt} />
      </div>
    </Page>
  )
}
