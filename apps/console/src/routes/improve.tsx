import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of Targets (Improve): the window stays. */
export const Route = createFileRoute('/improve')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/targets', search: search as never, replace: true })
  },
})
