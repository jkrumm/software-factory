import { createFileRoute, redirect } from '@tanstack/react-router'
import { FlowRoom } from '@/components/overview/flow-room'
import { flowFilters } from '@/lib/filters'

/** The filters of the list that stood here once: a bookmark with one of them still finds that list. */
const OLD_FILTERS = ['project', 'origin', 'state', 'class', 'q']

export const Route = createFileRoute('/flow')({
  /** `list` is the count whose list is open, `agent` the standing agent that is. */
  validateSearch: flowFilters.validateSearch,
  search: { middlewares: flowFilters.middlewares },
  beforeLoad: ({ location }) => {
    const asked = new URLSearchParams(location.searchStr)
    if (OLD_FILTERS.some((key) => asked.has(key)))
      throw redirect({ to: '/', search: Object.fromEntries(asked) as never, replace: true })
  },
  component: FlowRoom,
})
