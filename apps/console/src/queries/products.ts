import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchProductsLive, fetchShipped } from '@/lib/api'
import { shippedSearch } from '@/lib/shipped'
import { queueQuery, wayQuery } from './now.ts'

/** Which change each product's users have: the loop checks by the minute, and no change of the stream says it. */
export const productsLiveQuery = liveQuery(
  queryOptions({ queryKey: ['products-live'], queryFn: ({ signal }) => fetchProductsLive(signal) }),
  { class: 'ticker', every: 60_000 },
)

export function useProductsLive() {
  return useQuery(productsLiveQuery)
}

/** The queue as the Queue room reads it, so "Build it next" reads both again. */
export function useQueueList() {
  return useQuery(queueQuery)
}

export function useWayWeek() {
  return useQuery(wayQuery('7d'))
}

/** The server reaches back 31 days; a minute of the request's way stays inside them. */
const shippedOfProduct = (product: string, days: 7 | 31) =>
  liveQuery(
    queryOptions({
      queryKey: ['product-shipped', product, days],
      queryFn: ({ signal }) => {
        const now = Date.now()
        const from = new Date(now - days * 86_400_000 + 60_000).toISOString()
        return fetchShipped(shippedSearch({ window: '7d', from, to: '', product, seenBy: '' }, now, ''), signal)
      },
    }),
    { class: 'ticker', every: 60_000 },
  )

/** The newest page of what a product shipped in the last `days`. */
export function useProductShipped(product: string, days: 7 | 31, enabled = true) {
  return useQuery({ ...shippedOfProduct(product, days), enabled })
}
