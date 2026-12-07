import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useEffect } from 'react'
import {
  fetchDecision,
  fetchErrands,
  fetchIssueCards,
  fetchNeeds,
  fetchOpenForYou,
  fetchSince,
  markVisit,
} from '@/lib/api'
import { streamFed, warm } from './client.ts'

/** The first screen's list, shared by the hook and by the prefetch at boot. */
export const needsQuery = liveQuery(
  queryOptions({ queryKey: ['needs'], queryFn: ({ signal }) => fetchNeeds(signal) }),
  streamFed,
)

export function useNeeds() {
  return useQuery(needsQuery)
}

const openForYouQuery = liveQuery(
  queryOptions({ queryKey: ['open-for-you'], queryFn: ({ signal }) => fetchOpenForYou(signal) }),
  streamFed,
)

/** The Reports addressed to the owner that are open for him; a read moves no marker. */
export function useOpenForYou() {
  return useQuery(openForYouQuery)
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
 * The "Since you were here" band. A read moves no marker: it begins at the server's stored visit start. It does not poll
 * and the stream's changes never refetch it: it loads when the screen opens and when the window gets focus, and only while the tab is on screen (a hidden tab that reloads after a deploy waits).
 * The visit is marked by `useVisitMark`. Never persisted (`SNAPSHOT_EXCLUDED` in `main.tsx`).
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

/** How long after a pointer, key, wheel or touch move the owner counts as being there. */
const TOUCH_WINDOW_MS = 120_000
/** One mark per tab in this span; the server's visit gap (30 minutes) is the rule on its side. */
const MARK_GAP_MS = 30 * 60_000

let lastTouch = 0
let lastMark: number | null = null

/**
 * The owner's visit mark, the only thing that moves the server's visit marker. Posts once when the tab is visible and the
 * owner touched it (pointerdown, keydown, or a wheel or touch move: a scroll event also fires for a programmatic scroll) in the last 120 seconds, at most once per 30 minutes per tab: never on
 * focus alone, never from a poll or a stream change. Only the Needs-you band mounts it. The answer is the band of the visit
 * and replaces the query's data.
 */
export function useVisitMark(): void {
  const client = useQueryClient()
  useEffect(() => {
    const mark = () => {
      const at = Date.now()
      if (document.visibilityState !== 'visible' || at - lastTouch > TOUCH_WINDOW_MS) return
      if (lastMark !== null && at - lastMark < MARK_GAP_MS) return
      lastMark = at
      markVisit().then(
        ({ returned: _returned, ...band }) => client.setQueryData(sinceQuery.queryKey, band),
        () => {
          lastMark = null
        },
      )
    }
    const touch = () => {
      lastTouch = Date.now()
      mark()
    }
    // a scroll event also fires for a programmatic scroll (kept scroll, restoration), so his scroll is the wheel and the finger
    const touches = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const
    for (const name of touches) window.addEventListener(name, touch, { capture: true, passive: true })
    window.addEventListener('focus', mark)
    document.addEventListener('visibilitychange', mark)
    return () => {
      for (const name of touches) window.removeEventListener(name, touch, { capture: true })
      window.removeEventListener('focus', mark)
      document.removeEventListener('visibilitychange', mark)
    }
  }, [client])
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
const decisionQuery = (id: string) =>
  liveQuery(queryOptions({ queryKey: ['decision', id], queryFn: ({ signal }) => fetchDecision(id, signal) }), streamFed)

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
