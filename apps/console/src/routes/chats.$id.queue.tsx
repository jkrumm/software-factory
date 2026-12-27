import { createFileRoute } from '@tanstack/react-router'
import { QueueRoom } from '@/components/overview/queue'
import { queueFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/queue')({
  validateSearch: queueFilters.validateSearch,
  search: { middlewares: queueFilters.middlewares },
  component: QueueRoom,
})
