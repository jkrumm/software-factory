import type { ErrorComponentProps } from '@tanstack/react-router'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page, PageHeader } from '@/components/page'

/** What the shell shows while a route's chunk or loader is slow, when it fails and when no route matches. */
export function RoutePending() {
  return (
    <Page>
      <div aria-busy aria-label="Loading the screen" className="grid gap-2">
        {Array.from({ length: 4 }, (_, row) => (
          <Skeleton key={row} height={44} />
        ))}
      </div>
    </Page>
  )
}

export function RouteError({ reset }: ErrorComponentProps) {
  return (
    <Page>
      <PageHeader title="Screen failed" />
      <EmptyState
        title="This screen could not be drawn"
        cause="Try again; a reload gets the newest build."
        action={{ label: 'Try again', onClick: reset }}
      />
    </Page>
  )
}

export function RouteMissing() {
  return (
    <Page>
      <PageHeader title="Not found" />
      <EmptyState title="No screen has this address" cause="Choose a place in the navigation or search for it." />
    </Page>
  )
}
