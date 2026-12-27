import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchSettled } from '@/lib/api'
import { streamFed } from './client.ts'

/** What was settled without him, shared by the page Yours and the Overview's block. */
const settledQuery = liveQuery(
  queryOptions({ queryKey: ['settled'], queryFn: ({ signal }) => fetchSettled(signal) }),
  streamFed,
)

export function useSettled() {
  return useQuery(settledQuery)
}
