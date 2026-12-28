import { useControl } from 'basalt-ui'
import { Machines } from '@/components/overview/machines'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { machinesFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import { usePlacesReading } from '@/queries/now'

const [, , , , , ROOM] = ROOMS

/** How loaded each machine is now, what runs there and who waits for it, the fullest first. */
export function MachinesRoom() {
  const { reading, note } = usePlacesReading()
  const [at, setAt] = useControl(machinesFilters.field.at)
  return (
    <Page fluid>
      <RoomHead here={ROOM} at={at} reading={reading} {...(note ? { note } : {})}>
        <div className="flex min-w-0 flex-col gap-6">
          <Machines reading={reading} at={at} onAt={setAt} />
        </div>
      </RoomHead>
    </Page>
  )
}
