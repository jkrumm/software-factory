import { createFileRoute } from '@tanstack/react-router'
import { Overview } from '@/components/overview/overview'
import { overviewFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/overview')({
  validateSearch: overviewFilters.validateSearch,
  search: { middlewares: overviewFilters.middlewares },
  component: Overview,
})
