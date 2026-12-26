import { createRouter } from '@tanstack/react-router'
import { RouteError, RouteMissing, RoutePending } from './components/route-states.tsx'
import { routeTree } from './routeTree.gen'

/** `scrollRestoration` keeps the position of the containers marked `data-scroll-restoration-id` (the Console scrolls inside `main`, not the window) across back and forward. */
export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  scrollRestoration: true,
  defaultPendingComponent: RoutePending,
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: RouteMissing,
})

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** the document was opened from the Library, or from Reading's list: where its Back leads */
    fromLibrary?: boolean
    fromList?: boolean
  }
  interface Register {
    router: typeof router
  }
}
