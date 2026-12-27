import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { Machines } from '@/components/overview/machines'
import { PageStamp } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useConnection } from '@/lib/connection'
import { machinesFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import { usePlacesReading } from '@/queries/now'

export const Route = createFileRoute('/machines')({
  validateSearch: machinesFilters.validateSearch,
  search: { middlewares: machinesFilters.middlewares },
  component: MachinesRoom,
})

const [, , , , , ROOM] = ROOMS

/** How loaded each machine is now, what runs there and who waits for it, the fullest first. */
function MachinesRoom() {
  const { reading, note } = usePlacesReading()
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
        <Machines reading={reading} at={at} onAt={setAt} />
      </div>
    </Page>
  )
}
