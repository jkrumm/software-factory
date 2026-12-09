import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the accounts, now part of the Factory page: the lane stays. */
export const Route = createFileRoute('/accounts')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/factory', search: search as never, replace: true })
  },
})
