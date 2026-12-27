import { createFileRoute, redirect } from '@tanstack/react-router'
import { Flow, FlowHead } from '@/components/overview/flow'
import { FlowListSheet, StandingSheet } from '@/components/overview/flow-sheets'
import { PageStamp } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useConnection } from '@/lib/connection'
import { flowFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import { useFlowReading } from '@/queries/now'

/** The filters of the list that stood here once: a bookmark with one of them still finds that list. */
const OLD_FILTERS = ['project', 'origin', 'state', 'class', 'q']

export const Route = createFileRoute('/flow')({
  /** `list` is the count whose list is open, `agent` the standing agent that is. */
  validateSearch: flowFilters.validateSearch,
  search: { middlewares: flowFilters.middlewares },
  beforeLoad: ({ location }) => {
    const asked = new URLSearchParams(location.searchStr)
    if (OLD_FILTERS.some((key) => asked.has(key)))
      throw redirect({ to: '/', search: Object.fromEntries(asked) as never, replace: true })
  },
  component: FlowRoom,
})

const ROOM = ROOMS[4]

/** The factory as a living picture. It steers nothing: every count leads to its list, every square to its agent. */
function FlowRoom() {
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
