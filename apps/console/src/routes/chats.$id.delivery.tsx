import { createFileRoute } from '@tanstack/react-router'
import { DeliveryRoom } from '@/components/overview/delivery'
import { deliveryFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/delivery')({
  validateSearch: deliveryFilters.validateSearch,
  search: { middlewares: deliveryFilters.middlewares },
  component: DeliveryRoom,
})
