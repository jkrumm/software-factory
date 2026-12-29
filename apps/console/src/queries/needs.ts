import { queryOptions, useQueries, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useEffect } from 'react'
import { markingVisit } from '@/lib/away'
import {
  fetchDecision,
  fetchErrand,
  fetchErrands,
  fetchIssueCards,
  fetchNeeds,
  markVisit,
  writesRefused,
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

/** How long after a pointer, key, wheel or touch move the owner counts as being there. */
const TOUCH_WINDOW_MS = 120_000
/** One mark per tab in this span; the server's visit gap (30 minutes) is the rule on its side. */
const MARK_GAP_MS = 30 * 60_000

let lastTouch = 0
let lastMark: number | null = null

/**
 * The day of the daily letter whose link opened this tab (`/needs-you?letter=YYYY-MM-DD`), read once at module load: the
 * router drops a query key its route does not own. The first mark of the tab carries it; once sent it is gone.
 */
let letterDay: string | undefined = (() => {
  const day = new URLSearchParams(globalThis.location?.search ?? '').get('letter')
  return day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined
})()

/**
 * The owner's visit mark, the only thing that moves the server's visit marker. Posts once when the tab is visible and the
 * owner touched it (pointerdown, keydown, or a wheel or touch move: a scroll event also fires for a programmatic scroll) in the last 120 seconds, at most once per 30 minutes per tab (the first mark of a tab opened from the daily letter's link also names its day): never on
 * focus alone, never from a poll or a stream change. The shell mounts it, so any page counts as a visit.
 */
export function useVisitMark(): void {
  useEffect(() => {
    const mark = () => {
      const at = Date.now()
      if (document.visibilityState !== 'visible' || at - lastTouch > TOUCH_WINDOW_MS) return
      // a page with no way to write (opened on the server's host) would be refused at every touch
      if (writesRefused()) return
      // the letter's day is sent even within the gap of an earlier mark; every other call is a plain mark
      if (letterDay === undefined && lastMark !== null && at - lastMark < MARK_GAP_MS) return
      const letter = letterDay
      const before = lastMark
      lastMark = at
      letterDay = undefined
      const marked = markingVisit()
      markVisit(letter)
        .then(marked)
        .catch(() => {
          lastMark = before
          letterDay ??= letter
        })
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
  }, [])
}

/** The open Issues' cards (a twentieth of the palette's list): enough for the title of the Issue a waiting item belongs to. */
const openIssueCardsQuery = liveQuery(
  queryOptions({ queryKey: ['issue-cards', 'open'], queryFn: ({ signal }) => fetchIssueCards(signal, 'open') }),
  streamFed,
)

export function useOpenIssueCards(enabled = true) {
  return useQuery({ ...openIssueCardsQuery, enabled })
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

const errandQuery = (id: string) =>
  liveQuery(queryOptions({ queryKey: ['errands', id], queryFn: ({ signal }) => fetchErrand(id, signal) }), streamFed)

/** The Errands of one matter that has ended: `undefined` until each was read, a failed read left out. */
export function useEndedErrands(ids: readonly string[], ended: boolean) {
  return useQueries({
    queries: ids.map((id) => ({ ...errandQuery(id), enabled: ended })),
    combine: (reads) =>
      ended && reads.every((read) => !read.isPending) ? reads.flatMap((read) => read.data ?? []) : undefined,
  })
}

export function useErrands() {
  return useQuery(errandsQuery)
}
