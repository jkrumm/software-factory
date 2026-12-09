import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchPlanRoadmap, fetchRoadmap } from '@/lib/api'
import { debounced } from '@/lib/live'

export const roadmapQuery = liveQuery(
  queryOptions({ queryKey: ['roadmap'], queryFn: ({ signal }) => fetchRoadmap(signal) }),
  debounced,
)

export const planRoadmapQuery = liveQuery(
  queryOptions({ queryKey: ['plan-roadmap'], queryFn: ({ signal }) => fetchPlanRoadmap(signal) }),
  debounced,
)

/** One entry per plan with an open row, read at most once a minute like the product roadmap. */
export function usePlanRoadmap() {
  return useQuery(planRoadmapQuery)
}

/** The products to plan, from the same read. */
export function useToPlan() {
  return useQuery({ ...roadmapQuery, select: (model) => model.toPlan })
}

/** One row per product. A burst of changes costs one read a minute (`ROADMAP_DEBOUNCE_MS`). */
export function useRoadmap() {
  return useQuery(roadmapQuery)
}
