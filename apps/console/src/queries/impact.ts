import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import {
  fetchDecisionResults,
  fetchFinders,
  fetchFixFollow,
  fetchInsights,
  fetchShipped,
  fetchShipSplit,
} from '@/lib/api'
import { fed, fedStored } from '@/lib/live'
import { type ImpactWindow, WENT_WEEKS, windowStart } from '@/lib/impact'

// The reads of the Impact page. All move by the ship or by the day, so an Issue's change reads them again.

const everyMinute = fed(60_000)
/** The sums the server stores. */
const stored = fedStored(60_000)

/** The changes of a window: the counts by who sees them, and with `seenBy` the changes of one part, pictured first. */
export const impactShippedQuery = (window: ImpactWindow, seenBy: string) =>
  liveQuery(
    infiniteQueryOptions({
      queryKey: ['impact-shipped', window, seenBy],
      queryFn: ({ pageParam, signal }) => {
        const search = new URLSearchParams({ from: windowStart(window, Date.now()), first: 'picture' })
        if (seenBy) search.set('seenBy', seenBy)
        if (pageParam) search.set('cursor', pageParam)
        return fetchShipped(search.toString(), signal)
      },
      initialPageParam: '',
      getNextPageParam: (last) => last.next ?? undefined,
      placeholderData: keepPreviousData,
    }),
    everyMinute,
  )

export const insightsQuery = liveQuery(
  queryOptions({ queryKey: ['insights'], queryFn: ({ signal }) => fetchInsights(signal) }),
  stored,
)

export const decisionResultsQuery = liveQuery(
  queryOptions({ queryKey: ['decision-results'], queryFn: ({ signal }) => fetchDecisionResults(signal) }),
  stored,
)

export const fixFollowQuery = (days: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['fix-follow', days],
      queryFn: ({ signal }) => fetchFixFollow(days, signal),
      placeholderData: keepPreviousData,
    }),
    stored,
  )

/** One day more than the weeks drawn: the first of the days the read touches is a part day. */
export const shipWentQuery = liveQuery(
  queryOptions({
    queryKey: ['ship-went'],
    queryFn: ({ signal }) => fetchShipSplit(WENT_WEEKS * 7, signal),
  }),
  everyMinute,
)

/** The server keeps its answer a while, as long as the read costs. */
export const impactFindersQuery = liveQuery(
  queryOptions({ queryKey: ['impact-finders'], queryFn: ({ signal }) => fetchFinders(signal) }),
  stored,
)
