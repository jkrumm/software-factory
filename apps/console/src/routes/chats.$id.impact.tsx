import { createFileRoute } from '@tanstack/react-router'
import { ImpactRoom } from '@/components/impact/impact-room'
import { impactFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/impact')({
  validateSearch: impactFilters.validateSearch,
  search: { middlewares: impactFilters.middlewares },
  component: ImpactRoom,
})
