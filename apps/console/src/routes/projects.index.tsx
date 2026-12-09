import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the Projects index, now a section of the Factory page; a project's own page stays at `/projects/<name>`. */
export const Route = createFileRoute('/projects/')({
  beforeLoad: () => {
    throw redirect({ to: '/factory', hash: 'projects', replace: true })
  },
})
