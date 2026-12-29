import { createFileRoute } from '@tanstack/react-router'
import { HowFast } from '@/components/fast/how-fast'
import { fastFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/delivery')({
  validateSearch: fastFilters.validateSearch,
  search: { middlewares: fastFilters.middlewares },
  component: HowFast,
})
