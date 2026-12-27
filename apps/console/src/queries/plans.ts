import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchPlanGraph, fetchPlanWords } from '@/lib/api'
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

/** The settled words and choices of the open plan; a stored message or a ship moves it. */
export function usePlanWords(plan: string) {
  return useQuery(
    liveQuery(
      queryOptions({
        queryKey: ['plan-words', plan],
        queryFn: ({ signal }) => fetchPlanWords(plan, signal),
        retry: retryUnlessMissing,
      }),
      debounced,
    ),
  )
}
