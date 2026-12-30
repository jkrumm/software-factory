import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchPlanRoadmap } from '@/lib/api'
import { debounced } from '@/lib/live'

export const planRoadmapQuery = liveQuery(
  queryOptions({ queryKey: ['plan-roadmap'], queryFn: ({ signal }) => fetchPlanRoadmap(signal) }),
  debounced,
)

/** One entry per plan with an open row, read at most once a minute: the Roadmap card and the counts line. */
export function usePlanRoadmap(enabled = true) {
  return useQuery({ ...planRoadmapQuery, enabled })
}
