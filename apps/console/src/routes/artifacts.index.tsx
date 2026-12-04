import { createFileRoute, redirect } from '@tanstack/react-router'
import { readingFilters } from '@/lib/filters'

/** The address Reading had before it was Reading: it leads there with its filters. */
export const Route = createFileRoute('/artifacts/')({
  validateSearch: readingFilters.validateSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/reading', search, replace: true })
  },
})
