import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchRoadmap } from '@/lib/api'
import { debounced } from '@/lib/live'

export const roadmapQuery = liveQuery(
  queryOptions({ queryKey: ['roadmap'], queryFn: ({ signal }) => fetchRoadmap(signal) }),
  debounced,
)

/** The products to plan, from the same read. */
export function useToPlan() {
  return useQuery({ ...roadmapQuery, select: (model) => model.toPlan })
}

/** One row per product. A burst of changes costs one read a minute (`ROADMAP_DEBOUNCE_MS`). */
export function useRoadmap() {
  return useQuery(roadmapQuery)
}
