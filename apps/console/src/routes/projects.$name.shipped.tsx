import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the project's Shipped tab: what closed, on Work's tab Ended. */
export const Route = createFileRoute('/projects/$name/shipped')({
  beforeLoad: () => {
    throw redirect({ to: '/work/ended', replace: true })
  },
})
