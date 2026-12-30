import { createFileRoute } from '@tanstack/react-router'
import { LimitsRoom } from '@/components/overview/limits'
import { machinesFilters } from '@/lib/filters'

export const Route = createFileRoute('/limits/')({
  /** `at` is the hour whose panel is open. */
  validateSearch: machinesFilters.validateSearch,
  search: { middlewares: machinesFilters.middlewares },
  component: LimitsRoom,
})
