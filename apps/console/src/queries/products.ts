import { productOfRepo } from '@/lib/product'
import { OTHER_WORK, type ProductsLiveModel } from '@software-factory/contract'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchProduct, fetchProductHeads, fetchProductsLive } from '@/lib/api'
import { fed } from '@/lib/live'
import { queryClient, retryUnlessMissing, warm } from './client.ts'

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

/** The product a repo's rows carry, as the server names it: a repo of none is `OTHER_WORK`; unread, the repo's own name. */
const rowProduct = (live: ProductsLiveModel | null | undefined, repo: string): string =>
  live ? (productOfRepo(live, repo) ?? OTHER_WORK) : repo

export function useProductOf(): (repo: string) => string {
  const live = useQuery(productsLiveQuery)
  return (repo) => rowProduct(live.data, repo)
}

export async function productOfAddress(repo: string): Promise<string> {
  return rowProduct(await queryClient.query(productsLiveQuery).catch(() => null), repo)
}
