import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchTeam } from '@/lib/api'

/** The team record is not in the live stream and a shift takes minutes, so it polls once a minute. */
const teamQuery = liveQuery(queryOptions({ queryKey: ['team'], queryFn: ({ signal }) => fetchTeam(signal) }), {
  class: 'ticker',
  every: 60_000,
})

export function useTeam() {
  return useQuery(teamQuery)
}
