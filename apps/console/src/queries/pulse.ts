import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchPulse } from '@/lib/api'
import { streamFed } from './client.ts'

export const pulseQuery = liveQuery(
  queryOptions({ queryKey: ['pulse'], queryFn: ({ signal }) => fetchPulse(signal) }),
  streamFed,
)

export function usePulse() {
  return useQuery(pulseQuery)
}
