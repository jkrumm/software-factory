import { createFileRoute } from '@tanstack/react-router'
import { QueueRoom } from '@/components/overview/queue'
import { queueFilters } from '@/lib/filters'

export const Route = createFileRoute('/work/queued')({
  /** `product` and `reason` narrow the list, `all` draws every row: a filtered view is a linkable address. */
  validateSearch: queueFilters.validateSearch,
  search: { middlewares: queueFilters.middlewares },
  component: QueueRoom,
})
