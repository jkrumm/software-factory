import { Flow, FlowHead } from '@/components/overview/flow'
import { FlowListSheet, StandingSheet } from '@/components/overview/flow-sheets'
import { PageStamp } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useConnection } from '@/lib/connection'
import { ROOMS } from '@/lib/rooms'
import { useFlowReading } from '@/queries/now'

const ROOM = ROOMS[4]

/** The factory as a living picture. It steers nothing: every count leads to its list, every square to its agent. */
export function FlowRoom() {
  const { reading, note } = useFlowReading()
  const { label } = useConnection()
  return (
    <Page fluid>
      <PageHeader title={ROOM.name} {...(note ? { note } : {})} />
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} />
          <PageStamp reading={reading} way={label} />
        </div>
        <FlowHead reading={reading} />
        <Flow reading={reading} />
      </div>
      <FlowListSheet />
      <StandingSheet reading={reading} />
    </Page>
  )
}
