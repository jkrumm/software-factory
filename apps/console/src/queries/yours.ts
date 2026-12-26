import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchYours } from '@/lib/api'
import { streamFed } from './client.ts'

/** His list, shared by the page, the rail's badge, the header count and the prefetch at boot. */
export const yoursQuery = liveQuery(
  queryOptions({ queryKey: ['yours'], queryFn: ({ signal }) => fetchYours(signal) }),
  streamFed,
)

export function useYours() {
  return useQuery(yoursQuery)
}
