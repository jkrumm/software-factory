import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the accounts, now the Subscriptions page: the open account stays. */
export const Route = createFileRoute('/accounts')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/subscriptions', search: search as never, replace: true })
  },
})
