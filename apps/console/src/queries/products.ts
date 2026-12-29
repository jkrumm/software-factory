import { queryClient } from './client.ts'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchProduct, fetchProductHeads, fetchProductsLive } from '@/lib/api'
import { fed } from '@/lib/live'
import { retryUnlessMissing, warm } from './client.ts'

/** One product's page as one read; the answer carries everything its head says. */
const productQuery = (key: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['product', key],
      queryFn: ({ signal }) => fetchProduct(key, signal),
      retry: retryUnlessMissing,
    }),
    fed(60_000),
  )

/** Every product's head, for the pins in the rail. */
const productHeadsQuery = liveQuery(
  queryOptions({ queryKey: ['products'], queryFn: ({ signal }) => fetchProductHeads(signal) }),
  fed(60_000),
)

export const prefetchProduct = (key: string): void => warm(productQuery(key))

export function useProduct(key: string, enabled = true) {
  return useQuery({ ...productQuery(key), enabled })
}

export function useProductHeads(enabled = true) {
  return useQuery({ ...productHeadsQuery, enabled })
}

/** Which change each product's users have: the loop checks by the minute. */
export const productsLiveQuery = liveQuery(
  queryOptions({ queryKey: ['products-live'], queryFn: ({ signal }) => fetchProductsLive(signal) }),
  fed(60_000),
)

export function useProductsLive(enabled = true) {
  return useQuery({ ...productsLiveQuery, enabled })
}

/** The repos of some products; a product's own name stands for a repo where the products were not read. */
export function useReposOf(products: readonly string[]): ReadonlySet<string> {
  const live = useQuery(productsLiveQuery)
  const held = (live.data?.products ?? []).filter((one) => products.includes(one.product))
  return new Set([...products, ...held.flatMap((one) => one.repos.map((repo) => repo.repo))])
}

/** Names the product of a repo; the repo's own name where the products were not read. */
export function useProductOf(): (repo: string) => string {
  const live = useQuery(productsLiveQuery)
  return (repo) => live.data?.products.find((one) => one.repos.some((held) => held.repo === repo))?.product ?? repo
}

/** The product a repo belongs to; the repo's name where the products were not read, as a product mostly bears it. */
export async function productOfRepo(repo: string): Promise<string> {
  const live = await queryClient.query(productsLiveQuery).catch(() => null)
  return live?.products.find((one) => one.repos.some((held) => held.repo === repo))?.product ?? repo
}
