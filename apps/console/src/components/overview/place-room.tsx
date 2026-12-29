import { Link } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { PlaceStatus } from '@/components/overview/machines'
import { HeadPart } from '@/components/overview/part'
import { PlacePage } from '@/components/overview/place-page'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { machinesFilters } from '@/lib/filters'
import { capital } from '@/lib/limit-room'
import { ROOMS } from '@/lib/rooms'
import { usePlaceReading } from '@/queries/now'

const [, , , , , ROOM] = ROOMS

/** One place of the Machines room. */
export function PlaceRoom({ place }: { place: string }) {
  const { reading, note } = usePlaceReading(place)
  const [at, setAt] = useControl(machinesFilters.field.at)
  const answer = (
    <HeadPart name="place-head" testId="place-head" reading={reading}>
      {({ view }) => {
        if (view === null)
          return {
            sentence: `No place is called “${place}”`,
            facts: [
              <Link key="all" to="/limits/machines" className="rounded-sm underline focus-ring">
                All machines
              </Link>,
            ],
          }
        const { block, full } = view
        return {
          sentence: `${block.name}: ${block.load.words}`,
          aside: <PlaceStatus block={block} />,
          facts: [block.usage, capital(full), block.memory, block.reason],
        }
      }}
    </HeadPart>
  )
  return (
    <Page>
      <RoomHead here={ROOM} at={at} reading={reading} answer={answer} {...(note ? { note } : {})}>
        <div className="flex min-w-0 flex-col gap-6">
          <PlacePage reading={reading} at={at} onAt={setAt} />
        </div>
      </RoomHead>
    </Page>
  )
}
