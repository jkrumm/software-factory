import { QueryCache, type QueryExecuteOptions, type QueryKey } from '@tanstack/react-query'
// oxlint-disable-next-line basalt/import-boundary -- the snapshot is the whole dehydrated cache, restored as the first paint after a reload; persisted() keeps one keyed value per store, which this is not
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister'
import { createQueryClient, type Freshness } from 'basalt-ui/data'
import { ApiError, ShapeError, onNewerServer } from '@/lib/api'
import { isLive } from '@/lib/live'
import { POLL_MS, pollEvery, pollUnlessMissing } from '@/lib/policy'
import { retryDelay, retryNetworkError } from '@/lib/restart'
import { checkForUpdate } from '@/lib/update'

// an answer with fields this bundle does not know is read as it is, and the new bundle is fetched in the background
onNewerServer(checkForUpdate)

const DAY_MS = 24 * 60 * 60 * 1000
export const SNAPSHOT_MAX_AGE_MS = 7 * DAY_MS

/** gcTime is not below the snapshot's maxAge: a persisted query must outlive the page to be restored. */
export const queryClient = createQueryClient({
  // a shape mismatch is the server being newer than this bundle: look for the new bundle now instead of retrying
  queryCache: new QueryCache({
    onError: (error) => {
      if (error instanceof ShapeError) checkForUpdate()
    },
  }),
  defaultOptions: {
    queries: {
      gcTime: SNAPSHOT_MAX_AGE_MS,
      // a server restart is waited out: a network error is retried with backoff for as long as the restart window is open
      retry: (count, error) => retryNetworkError(error) || (!(error instanceof ShapeError) && count < 1),
      retryDelay,
    },
  },
})

export const persister = createSyncStoragePersister({ storage: window.localStorage, key: 'console-snapshot' })

/** An unknown project, Issue or host route (404) is not retried: its page says so. */
export const retryUnlessMissing = (count: number, error: Error) =>
  retryNetworkError(error) || (!(error instanceof ApiError && error.status === 404) && count < 1)

/**
 * A read the change stream keeps current: polled every 15 s while the stream is not open, once a minute as a safety while it
 * is (`pollEvery`). `startLive` re-arms every query when the stream opens or drops.
 */
export const streamFed: Freshness = { class: 'ticker', every: () => pollEvery(isLive()) }

/** As `streamFed`, but a read whose last answer was a 404 stops polling: nothing changes under a number no Issue has. */
export const streamFedUnlessMissing: Freshness = {
  class: 'ticker',
  every: (query) =>
    pollUnlessMissing(isLive(), query.state.error instanceof ApiError ? query.state.error.status : null),
}

/** A reading the stream does not carry (an account, a machine): polled every 15 s whether or not the stream is open. */
export const polled: Freshness = { class: 'ticker', every: POLL_MS }

/** A prefetched answer (a hover, a focus) is good for this long: opening the item within it shows it with no wait. */
export const PREFETCH_STALE_MS = 30_000

/** Starts a read ahead of the paint without waiting for it; a failure shows in the component's own query. */
export function warm<TQueryFnData, TData, TQueryKey extends QueryKey>(
  options: QueryExecuteOptions<TQueryFnData, Error, TData, TQueryFnData, TQueryKey>,
): void {
  void queryClient.query({ ...options, staleTime: PREFETCH_STALE_MS }).catch(() => undefined)
}
