import { createFileRoute, redirect } from '@tanstack/react-router'
import { projectWorkSearch } from '@/lib/work-url'

/** The old address of the project's Shipped tab: what closed on Work, filtered to the project. */
export const Route = createFileRoute('/projects/$name/shipped')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/work', search: projectWorkSearch(params.name, 'done') as never, replace: true })
  },
})
