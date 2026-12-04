import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of Capacity (Throughput): the window stays. */
export const Route = createFileRoute('/throughput')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/capacity', search: search as never, replace: true })
  },
})
