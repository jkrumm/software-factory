import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchMarks } from '@/lib/api'
import { streamFed, warm } from './client.ts'

/** Every mark of one project: its Marks tab and the count on the tab. */
const projectMarksQuery = (repo: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['marks', repo, 'all'],
      queryFn: ({ signal }) => fetchMarks({ repo, state: 'all' }, signal),
    }),
    streamFed,
  )

/** The marks of every project that wait for the next sitting: the one line of Needs you. */
const keptMarksQuery = liveQuery(
  queryOptions({
    queryKey: ['marks', '', 'deferred'],
    queryFn: ({ signal }) => fetchMarks({ state: 'deferred' }, signal),
  }),
  streamFed,
)

export function useProjectMarks(repo: string) {
  return useQuery(projectMarksQuery(repo))
}

export function useKeptMarks() {
  return useQuery(keptMarksQuery)
}

export function prefetchProjectMarks(repo: string): void {
  warm(projectMarksQuery(repo))
}
