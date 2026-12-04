import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchDecision, fetchErrands, fetchIssueCards, fetchNeeds, fetchSince } from '@/lib/api'
import { streamFed, warm } from './client.ts'

/** The first screen's list, shared by the hook and by the prefetch at boot. */
export const needsQuery = liveQuery(
  queryOptions({ queryKey: ['needs'], queryFn: ({ signal }) => fetchNeeds(signal) }),
  streamFed,
)

export function useNeeds() {
  return useQuery(needsQuery)
}

/** Resolves when the tab is on screen (at once when it already is): a hidden tab that reloads must not read the band. */
function untilVisible(signal: AbortSignal): Promise<void> {
  if (document.visibilityState === 'visible') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const listeners = new AbortController()
    const onChange = () => {
      if (document.visibilityState !== 'visible') return
      listeners.abort()
      resolve()
    }
    const onAbort = () => {
      listeners.abort()
      reject(signal.reason)
    }
    document.addEventListener('visibilitychange', onChange, { signal: listeners.signal })
    signal.addEventListener('abort', onAbort, { signal: listeners.signal })
  })
}

/**
 * The "Since you were here" band. Reading it moves the server's visit marker, so only the Needs-you screen mounts this.
 * It does not poll and the stream's changes never refetch it (a tab left open would keep the visit alive for ever): it loads when the screen opens and when the window gets focus, and only while the tab is on screen (a hidden tab that reloads after a deploy waits).
 * A refetch inside the visit returns the same band. Never persisted (`SNAPSHOT_EXCLUDED` in `main.tsx`).
 */
const sinceQuery = liveQuery(
  queryOptions({
    queryKey: ['since'],
    queryFn: async ({ signal }) => {
      await untilVisible(signal)
      return fetchSince(signal)
    },
  }),
  'standard',
)

export function useSince() {
  return useQuery(sinceQuery)
}

/** The open Issues' cards (a twentieth of the palette's list): enough for the title of the Issue a waiting item belongs to. */
const openIssueCardsQuery = liveQuery(
  queryOptions({ queryKey: ['issue-cards', 'open'], queryFn: ({ signal }) => fetchIssueCards(signal, 'open') }),
  streamFed,
)

export function useOpenIssueCards() {
  return useQuery(openIssueCardsQuery)
}

/** The detail of one item that waits: the same invalidation as the lists, so an answer elsewhere shows at once. */
export const decisionQuery = (id: string) =>
  liveQuery(
    queryOptions({ queryKey: ['decision', id], queryFn: ({ signal }) => fetchDecision(id, signal) }),
    streamFed,
  )

export function useDecision(id: string) {
  return useQuery(decisionQuery(id))
}

export function prefetchDecision(id: string): void {
  warm(decisionQuery(id))
}

const errandsQuery = liveQuery(
  queryOptions({ queryKey: ['errands'], queryFn: ({ signal }) => fetchErrands(signal) }),
  streamFed,
)

export function useErrands() {
  return useQuery(errandsQuery)
}
