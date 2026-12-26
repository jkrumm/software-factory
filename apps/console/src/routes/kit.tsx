import { createFileRoute, redirect } from '@tanstack/react-router'

/** The kit fixtures page is gone (basalt-ui's docs show the shipped parts): an old address lands on the Overview. */
export const Route = createFileRoute('/kit')({
  beforeLoad: () => {
    throw redirect({ to: '/', replace: true })
  },
})
