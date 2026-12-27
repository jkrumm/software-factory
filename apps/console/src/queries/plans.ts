import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchPlanGraph } from '@/lib/api'
import { debounced } from '@/lib/live'
import { retryUnlessMissing } from './client.ts'

/** The steps of one plan, asked for the open plan only: the read is slow, so it is read again at the roadmap's pace. */
export function usePlanGraph(plan: string | null) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['plan-graph', plan],
        queryFn: ({ signal }) => fetchPlanGraph(plan ?? '', signal),
        enabled: plan !== null,
        retry: retryUnlessMissing,
      }),
      debounced,
    ),
  )
}
