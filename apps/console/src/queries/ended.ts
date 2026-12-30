import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery, shotState } from 'basalt-ui/data'
import { fetchEnded } from '@/lib/api'
import { streamFed } from './client.ts'

/** The agents whose change closed in the last 24 hours; the Ended page and the rail count the same rows. */
const endedQuery = liveQuery(
  queryOptions({ queryKey: ['ended'], queryFn: ({ signal }) => fetchEnded(signal) }),
  streamFed,
)

export const useEnded = () => shotState(useQuery(endedQuery))
