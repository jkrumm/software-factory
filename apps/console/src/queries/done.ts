import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchDone } from '@/lib/api'

const DONE_POLL_MS = 5 * 60_000

/** A fixed window, so the stream does not carry it: polled every 5 minutes. */
const doneQuery = liveQuery(queryOptions({ queryKey: ['done'], queryFn: ({ signal }) => fetchDone(signal) }), {
  class: 'ticker',
  every: DONE_POLL_MS,
})

export function useDone() {
  return useQuery(doneQuery)
}
