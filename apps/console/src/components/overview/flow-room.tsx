import { Flow } from '@/components/overview/flow'
import { FlowListSheet, StandingSheet } from '@/components/overview/flow-sheets'
import { RoomHead } from '@/components/overview/rooms'
import { Sentence } from '@/components/overview/sentence'
import { Page } from '@/components/page'
import { ROOMS } from '@/lib/rooms'
import { useFlowReading, useNowReadings } from '@/queries/now'

const ROOM = ROOMS[4]

/** The factory as one picture. It steers nothing: every count leads to its list, every mark to its change. */
export function FlowRoom() {
  const { reading, note } = useFlowReading()
  // the Overview's verdict, so the two never contradict each other
  const { now } = useNowReadings('24h')
  return (
    <Page>
      <RoomHead
        here={ROOM}
        reading={reading}
        answer={<Sentence reading={now.headline} readArgs={['--window', '24h']} />}
        {...(note ? { note } : {})}
      >
        <Flow reading={reading} />
        <FlowListSheet />
        <StandingSheet reading={reading} />
      </RoomHead>
    </Page>
  )
}
