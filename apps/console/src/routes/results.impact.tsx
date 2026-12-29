import { createFileRoute } from '@tanstack/react-router'
import { ImpactRoom } from '@/components/impact/impact-room'
import { impactFilters } from '@/lib/filters'

export const Route = createFileRoute('/results/impact')({
  /** `window` of the head and `part` of the bar that is open, `by` of the stack. */
  validateSearch: impactFilters.validateSearch,
  search: { middlewares: impactFilters.middlewares },
  component: ImpactRoom,
})
