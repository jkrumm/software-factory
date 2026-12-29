import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchTeam } from '@/lib/api'
import { fed } from '@/lib/live'

/** A shift takes minutes: without the stream, once a minute. */
const teamQuery = liveQuery(
  queryOptions({ queryKey: ['team'], queryFn: ({ signal }) => fetchTeam(signal) }),
  fed(60_000),
)

export function useTeam() {
  return useQuery(teamQuery)
}
