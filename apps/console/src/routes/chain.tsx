import { createFileRoute, redirect } from '@tanstack/react-router'

/** The Chain is a view of Work: an old link or bookmark lands there with its project and its open peek. */
export const Route = createFileRoute('/chain')({
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/work',
      search: { ...(search as Record<string, unknown>), as: 'chain' } as never,
      replace: true,
    })
  },
})
