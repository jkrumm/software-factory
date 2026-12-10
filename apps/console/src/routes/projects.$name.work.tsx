import { createFileRoute, redirect } from '@tanstack/react-router'
import { projectWorkSearch } from '@/lib/work-url'

/** The old address of the project's Work tab: Work, filtered to the project. */
export const Route = createFileRoute('/projects/$name/work')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/work', search: projectWorkSearch(params.name) as never, replace: true })
  },
})
