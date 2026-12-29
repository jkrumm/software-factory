import { createFileRoute, redirect } from '@tanstack/react-router'
import { Overview } from '@/components/overview/overview'
import { overviewFilters, overviewSearch } from '@/lib/filters'
import { workSearchOf } from '@/lib/work'

export const Route = createFileRoute('/')({
  /** The Overview has no list of open Issues: an old `show`, `state`, `project` or `origin` address is a view of Work. */
  validateSearch: overviewSearch,
  search: { middlewares: overviewFilters.middlewares },
  beforeLoad: ({ search }) => {
    const target = workSearchOf(search)
    if (!target) return
    // the Overview's own fields, at their defaults here, are none of Work's
    const own: readonly string[] = overviewFilters.keys
    const theirs = Object.fromEntries(Object.entries(target).filter(([key]) => !own.includes(key)))
    throw redirect({ to: '/work', search: theirs as never, replace: true })
  },
  component: Overview,
})
