import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchRoadmap } from '@/lib/api'
import { debounced } from '@/lib/live'

const roadmapQuery = liveQuery(
  queryOptions({ queryKey: ['roadmap'], queryFn: ({ signal }) => fetchRoadmap(signal) }),
  debounced,
)

/** One row per product. A burst of changes costs one read a minute (`ROADMAP_DEBOUNCE_MS`). */
export function useRoadmap() {
  return useQuery(roadmapQuery)
}
