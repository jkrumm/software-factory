import { useControl } from 'basalt-ui'
import { PlacePage } from '@/components/overview/place-page'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { machinesFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import { usePlaceReading } from '@/queries/now'

const [, , , , , ROOM] = ROOMS

/** One place of the Machines room. */
export function PlaceRoom({ place }: { place: string }) {
  const { reading, note } = usePlaceReading(place)
  const [at, setAt] = useControl(machinesFilters.field.at)
  return (
    <Page fluid>
      <RoomHead here={ROOM} at={at} reading={reading} {...(note ? { note } : {})}>
        <div className="flex min-w-0 flex-col gap-6">
          <PlacePage reading={reading} address={place} at={at} onAt={setAt} />
        </div>
      </RoomHead>
    </Page>
  )
}
