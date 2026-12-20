import { queryOptions, useQuery } from '@tanstack/react-query'
import { AGENTS_DEFAULT_DAYS } from '@software-factory/contract'
import { liveQuery } from 'basalt-ui/data'
import { fetchAgents } from '@/lib/api'
import { streamFed } from './client.ts'

/** What each loop and team member filed over the read's default window, and what became of it. */
const agentsQuery = liveQuery(
  queryOptions({
    queryKey: ['agents', AGENTS_DEFAULT_DAYS],
    queryFn: ({ signal }) => fetchAgents(AGENTS_DEFAULT_DAYS, signal),
  }),
  streamFed,
)

export function useAgents() {
  return useQuery(agentsQuery)
}
