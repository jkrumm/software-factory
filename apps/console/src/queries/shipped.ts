import { infiniteQueryOptions, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { liveQuery, shotState } from 'basalt-ui/data'
import { fetchShipped } from '@/lib/api'
import { fed } from '@/lib/live'
import { type ShippedAsk, shippedSearch } from '@/lib/shipped'

/** A ship reads it again; without the stream once a minute. */
const everyMinute = fed(60_000)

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
