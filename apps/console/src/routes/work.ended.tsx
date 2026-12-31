import { createFileRoute } from '@tanstack/react-router'
import { EndedAgents } from '@/components/work/ended'
import { endedFilters } from '@/lib/filters'

export const Route = createFileRoute('/work/ended')({
  /** `/work/ended?outcome=dropped&product=argo&q=cache`. */
  validateSearch: endedFilters.validateSearch,
  search: { middlewares: endedFilters.middlewares },
  component: EndedAgents,
})
