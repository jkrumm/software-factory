import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of Capacity, now part of the Factory page: the window, the lane and the open account stay. */
export const Route = createFileRoute('/capacity')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/factory', search: search as never, replace: true })
  },
})
