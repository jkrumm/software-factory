import { infiniteQueryOptions, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { type Freshness, liveQuery, shotState } from 'basalt-ui/data'
import { fetchShipped } from '@/lib/api'
import { type ShippedAsk, shippedSearch } from '@/lib/shipped'

/** The stream says nothing about a picture or a page of a long list: once a minute is enough. */
const everyMinute = { class: 'ticker', every: 60_000 } satisfies Freshness

const shippedQuery = (ask: ShippedAsk) =>
  liveQuery(
    infiniteQueryOptions({
      queryKey: ['shipped', ask],
      queryFn: ({ pageParam, signal }) => fetchShipped(shippedSearch(ask, Date.now(), pageParam), signal),
      initialPageParam: '',
      getNextPageParam: (last) => last.next ?? undefined,
      // another filter keeps the lines on screen until its own arrive
      placeholderData: keepPreviousData,
    }),
    everyMinute,
  )

export const useShipped = (ask: ShippedAsk) => shotState(useInfiniteQuery(shippedQuery(ask)))
