import { createFileRoute } from '@tanstack/react-router'
import { HowFast } from '@/components/fast/how-fast'
import { fastFilters } from '@/lib/filters'

export const Route = createFileRoute('/results/fast')({
  /** `window` is 24 h or 7 days, `open` the fold that is open, with what it is narrowed to: a view is a linkable address. */
  validateSearch: fastFilters.validateSearch,
  search: { middlewares: fastFilters.middlewares },
  component: HowFast,
})
