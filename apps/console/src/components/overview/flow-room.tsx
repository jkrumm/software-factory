import { Flow, FlowHead } from '@/components/overview/flow'
import { FlowListSheet, StandingSheet } from '@/components/overview/flow-sheets'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { ROOMS } from '@/lib/rooms'
import { useFlowReading } from '@/queries/now'

const ROOM = ROOMS[4]

/** The factory as a living picture. It steers nothing: every count leads to its list, every square to its agent. */
export function FlowRoom() {
  const { reading, note } = useFlowReading()
  return (
    <Page fluid>
      <RoomHead here={ROOM} reading={reading} {...(note ? { note } : {})}>
        <div className="flex min-w-0 flex-col gap-4">
          <FlowHead reading={reading} />
          <Flow reading={reading} />
        </div>
        <FlowListSheet />
        <StandingSheet reading={reading} />
      </RoomHead>
    </Page>
  )
}
