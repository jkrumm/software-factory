import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of Targets (Improve), now part of the Factory page: the window stays. */
export const Route = createFileRoute('/improve')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/factory', search: search as never, replace: true })
  },
})
