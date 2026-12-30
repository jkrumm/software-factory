import { createFileRoute } from '@tanstack/react-router'
import { CameOutPage } from '@/components/results/came-out'
import { shippedFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/impact')({
  validateSearch: shippedFilters.validateSearch,
  search: { middlewares: shippedFilters.middlewares },
  component: CameOutPage,
})
