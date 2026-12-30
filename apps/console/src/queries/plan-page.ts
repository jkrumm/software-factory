import { queryOptions, useQueries } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchPlanOfRoadmap } from '@/lib/api'
import { debounced } from '@/lib/live'
import { foundIn, type PlanFound, plansAt } from '@/lib/plan-page'
import { usePlanRoadmap } from '@/queries/roadmap'

/** The roadmap of one plan, a finished one however old. */
const planOfRoadmapQuery = (plan: string) =>
  liveQuery(
    queryOptions({ queryKey: ['plan-roadmap', plan], queryFn: ({ signal }) => fetchPlanOfRoadmap(plan, signal) }),
    debounced,
  )

/**
 * The plan an address means, for its page and its menu alike. `product` is the live product the address names, undefined
 * when it names none; `enabled` is false until the products are read.
 */
export function usePlanAt(
  name: string,
  folder: string,
  product: { product: string; repos: readonly string[] } | undefined,
  enabled: boolean,
) {
  const roadmap = usePlanRoadmap(enabled)
  const ready = enabled && (roadmap.data !== undefined || roadmap.isError)
  const ids = ready ? plansAt(roadmap.data, name, folder, product) : []
  // one read per id the address may mean, the likeliest first
  const reads = useQueries({ queries: ids.map(planOfRoadmapQuery) })
  let found: PlanFound | undefined
  for (const [index, read] of reads.entries()) {
    // a later id never answers while an earlier one is still read
    if (!read.data) break
    found = foundIn(read.data, ids[index] as string) ?? undefined
    if (found) break
  }
  // a plan the roadmap lists is answered from it at once: the read of one plan alone takes seconds
  const first = ids[0]
  if (!found && first && roadmap.data && !reads[0]?.data) found = foundIn(roadmap.data, first) ?? undefined
  return { roadmap: roadmap.data, ids, reads, found, settled: found !== undefined || reads.every((r) => r.data) }
}
