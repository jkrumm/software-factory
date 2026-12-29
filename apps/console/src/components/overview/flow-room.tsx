import { Flow } from '@/components/overview/flow'
import { FlowListSheet, StandingSheet } from '@/components/overview/flow-sheets'
import { HeadPart } from '@/components/overview/part'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { ROOMS } from '@/lib/rooms'
import { useFlowReading } from '@/queries/now'

const ROOM = ROOMS[4]

/** The factory as a living picture. It steers nothing: every count leads to its list, every square to its agent. */
export function FlowRoom() {
  const { reading, note } = useFlowReading()
  // the one thing worth knowing: where it jams, or that nothing does
  const answer = (
    <HeadPart name="flow-head" testId="flow-head" reading={reading}>
      {({ head: { jam, words } }) => ({ sentence: jam ? `${jam.count} ${jam.words}` : words })}
    </HeadPart>
  )
  return (
    <Page>
      <RoomHead here={ROOM} reading={reading} answer={answer} {...(note ? { note } : {})}>
        <Flow reading={reading} />
        <FlowListSheet />
        <StandingSheet reading={reading} />
      </RoomHead>
    </Page>
  )
}
