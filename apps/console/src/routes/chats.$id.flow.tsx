import { createFileRoute } from '@tanstack/react-router'
import { FlowRoom } from '@/components/overview/flow-room'
import { flowFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/flow')({
  validateSearch: flowFilters.validateSearch,
  search: { middlewares: flowFilters.middlewares },
  component: FlowRoom,
})
