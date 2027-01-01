import { createRouter } from '@tanstack/react-router'
import { RouteError, RouteMissing, RoutePending } from './components/route-states.tsx'
import { routeTree } from './routeTree.gen'

/** `scrollRestoration` keeps the position of the containers marked `data-scroll-restoration-id` (the Console scrolls inside `main`, not the window) across back and forward. */
export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  scrollRestoration: true,
  // without it a page opened from a scrolled one keeps that scroll: the router resets the window alone
  scrollToTopSelectors: ['[data-scroll-restoration-id]:not([data-conversation-scroller])'],
  defaultPendingComponent: RoutePending,
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: RouteMissing,
})

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** the document was opened from Documents: where its Back leads */
    fromLibrary?: boolean
  }
  interface Register {
    router: typeof router
  }
}
