import { createFileRoute, redirect } from '@tanstack/react-router'

/** Checks and Setup are one page now: the old address leads on. */
export const Route = createFileRoute('/projects/$name/health')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/projects/$name/setup', params, replace: true })
  },
})
