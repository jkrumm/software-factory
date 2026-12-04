import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchEndeavours } from '@/lib/api'
import { useLive } from '@/lib/live'
import { pollEvery } from '@/lib/policy'

const endeavoursQuery = (live: boolean) =>
  liveQuery(
    queryOptions({
      queryKey: ['endeavours'],
      queryFn: ({ signal }) => fetchEndeavours(signal),
    }),
    { class: 'ticker', every: pollEvery(live) },
  )

/** The endeavours and the night: their figures follow the stream, a summary is written at most once an hour. */
export function useEndeavours(enabled: boolean) {
  const live = useLive()
  return useQuery({ ...endeavoursQuery(live), enabled })
}
