import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchDecisionResults, fetchFinders, fetchFixFollow, fetchInsights, fetchShipSplit } from '@/lib/api'
import { fed } from '@/lib/live'
import { WENT_WEEKS } from '@/lib/impact'

// The reads of what is worth an act, what came of decisions and where the work went. All move by the ship or by the day, so an Issue's change reads them again.

const everyMinute = fed(60_000)

export const insightsQuery = liveQuery(
  queryOptions({ queryKey: ['insights'], queryFn: ({ signal }) => fetchInsights(signal) }),
  everyMinute,
)

export const decisionResultsQuery = liveQuery(
  queryOptions({ queryKey: ['decision-results'], queryFn: ({ signal }) => fetchDecisionResults(signal) }),
  everyMinute,
)

export const fixFollowQuery = (days: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['fix-follow', days],
      queryFn: ({ signal }) => fetchFixFollow(days, signal),
      placeholderData: keepPreviousData,
    }),
    everyMinute,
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
  everyMinute,
)
