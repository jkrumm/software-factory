import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchRunway } from '@/lib/api'
import { debounced } from '@/lib/live'
import { warm } from './client.ts'

const runwayQuery = liveQuery(
  queryOptions({ queryKey: ['runway'], queryFn: ({ signal }) => fetchRunway(signal) }),
  debounced,
)

/** Warms the runway before a screen that reads it mounts. */
export function prefetchRunway(): void {
  warm(runwayQuery)
}

/** How long the queued work lasts, per project and in all. It weighs every open Issue, so it is read at most once a minute. */
export function useRunway() {
  return useQuery(runwayQuery)
}
