import { createFileRoute } from '@tanstack/react-router'
import { CameOutPage } from '@/components/results/came-out'
import { shippedFilters } from '@/lib/filters'

export const Route = createFileRoute('/results/')({
  /** `/results?window=7d&product=Suite&seenBy=him`, or `from` and `to` for a stretch of the clock. */
  validateSearch: shippedFilters.validateSearch,
  search: { middlewares: shippedFilters.middlewares },
  component: CameOutPage,
})
