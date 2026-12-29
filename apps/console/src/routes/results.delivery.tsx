import { createFileRoute } from '@tanstack/react-router'
import { DeliveryRoom } from '@/components/overview/delivery'
import { deliveryFilters } from '@/lib/filters'

export const Route = createFileRoute('/results/delivery')({
  /** `window` is 24 h or 7 days, `product` opens that product's ships: a filtered view is a linkable address. */
  validateSearch: deliveryFilters.validateSearch,
  search: { middlewares: deliveryFilters.middlewares },
  component: DeliveryRoom,
})
