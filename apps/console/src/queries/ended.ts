import { infiniteQueryOptions, keepPreviousData, queryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { liveQuery, shotState } from 'basalt-ui/data'
import { fetchEnded, fetchEndedDays } from '@/lib/api'
import { type EndedAsk, endedSearch } from '@/lib/ended'
import { streamFed } from './client.ts'

/** The agents whose change closed in the last 24 hours; the Ended page's head and the rail count the same rows. */
const endedQuery = liveQuery(
  queryOptions({ queryKey: ['ended'], queryFn: ({ signal }) => fetchEnded(signal) }),
  streamFed,
)

export const useEnded = () => shotState(useQuery(endedQuery))

/** The browser's zone by name, which the server counts his days in. */
const zone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone

/** The 30 days under the head, a page at a time; under the same live key, so a close reads both again. */
const endedDaysQuery = (ask: EndedAsk) =>
  liveQuery(
    infiniteQueryOptions({
      queryKey: ['ended', 'days', ask],
      queryFn: ({ pageParam, signal }) => fetchEndedDays(endedSearch(ask, pageParam, zone()), signal),
      initialPageParam: '',
      getNextPageParam: (last) => last.next ?? undefined,
      // another filter keeps the rows on screen until its own arrive
      placeholderData: keepPreviousData,
    }),
    streamFed,
  )

export const useEndedDays = (ask: EndedAsk) => shotState(useInfiniteQuery(endedDaysQuery(ask)))
