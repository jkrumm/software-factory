import { Loading } from '@/components/loading'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { Page, PageHead, Missing } from '@/components/page'

/** What the shell shows while a route's chunk or loader is slow, when it fails and when no route matches. */
export function RoutePending() {
  return (
    <Page>
      <div aria-busy aria-label="Loading the screen" className="grid gap-2">
        {Array.from({ length: 4 }, (_, row) => (
          <Loading key={row} height={44} />
        ))}
      </div>
    </Page>
  )
}

export function RouteError({ reset }: ErrorComponentProps) {
  return (
    <Page>
      <PageHead title="Screen failed" />
      <Missing
        says="This screen could not be drawn"
        why="Try again; a reload gets the newest build."
        action={{ label: 'Try again', onClick: reset }}
      />
    </Page>
  )
}

export function RouteMissing() {
  return (
    <Page>
      <PageHead title="Not found" />
      <Missing says="No screen has this address" why="Choose a place in the navigation or search for it." />
    </Page>
  )
}
