import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the Health tab. */
export const Route = createFileRoute('/projects/$name/hygiene')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/projects/$name/health', params, replace: true })
  },
})
