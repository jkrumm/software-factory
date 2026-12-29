import { useControl } from 'basalt-ui'
import { Machines } from '@/components/overview/machines'
import { HeadPart } from '@/components/overview/part'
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
  const answer = (
    <HeadPart name="places-head" testId="machines-head" reading={reading}>
      {(view) => ({ sentence: view.title, facts: [view.line] })}
    </HeadPart>
  )
  return (
    <Page>
      <RoomHead here={ROOM} at={at} reading={reading} answer={answer} {...(note ? { note } : {})}>
        <Machines reading={reading} at={at} onAt={setAt} />
      </RoomHead>
    </Page>
  )
}
