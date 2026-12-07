import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchEndeavours, fetchPulse } from '@/lib/api'
import { streamFed } from './client.ts'

export const pulseQuery = liveQuery(
  queryOptions({ queryKey: ['pulse'], queryFn: ({ signal }) => fetchPulse(signal) }),
  streamFed,
)

export function usePulse() {
  return useQuery(pulseQuery)
}

const endeavoursQuery = liveQuery(
  queryOptions({ queryKey: ['endeavours'], queryFn: ({ signal }) => fetchEndeavours(signal) }),
  streamFed,
)

/** The endeavours and the night: their figures follow the stream, a summary is written at most once an hour. */
export function useEndeavours(enabled: boolean) {
  return useQuery({ ...endeavoursQuery, enabled })
}
