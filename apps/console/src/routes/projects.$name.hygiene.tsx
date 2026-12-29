import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the Setup view. */
export const Route = createFileRoute('/projects/$name/hygiene')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/projects/$name/setup', params, replace: true })
  },
})
