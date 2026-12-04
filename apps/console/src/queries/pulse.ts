// The Pulse's own read beside the shared ones of `lib/queries.ts`: the night.
import { queryOptions, useQuery } from '@tanstack/react-query'
import { fetchEndeavours } from '@/lib/api'
import { useLive } from '@/lib/live'
import { pollEvery } from '@/lib/policy'

const endeavoursQuery = queryOptions({
  queryKey: ['endeavours'],
  queryFn: ({ signal }) => fetchEndeavours(signal),
})

/** The endeavours and the night: their figures follow the stream, a summary is written at most once an hour. */
export function useEndeavours(enabled: boolean) {
  const live = useLive()
  // oxlint-disable-next-line basalt/data-primitive -- every query of this client polls with pollEvery; liveQuery needs createQueryClient
  return useQuery({ ...endeavoursQuery, enabled, refetchInterval: pollEvery(live) })
}
