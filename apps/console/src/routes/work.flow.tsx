import { createFileRoute } from '@tanstack/react-router'
import { FlowRoom } from '@/components/overview/flow-room'
import { flowFilters } from '@/lib/filters'

export const Route = createFileRoute('/work/flow')({
  /** `list` is the count whose list is open, `agent` the standing agent that is. */
  validateSearch: flowFilters.validateSearch,
  search: { middlewares: flowFilters.middlewares },
  component: FlowRoom,
})
