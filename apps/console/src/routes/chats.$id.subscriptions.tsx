import { createFileRoute } from '@tanstack/react-router'
import { SubscriptionsRoom } from '@/components/overview/subscriptions-room'
import { subscriptionFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/subscriptions')({
  validateSearch: subscriptionFilters.validateSearch,
  search: { middlewares: subscriptionFilters.middlewares },
  component: SubscriptionsRoom,
})
