import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchArtifact, fetchArtifactChanges, fetchArtifactPlans, fetchArtifactView, fetchIssue } from '@/lib/api'
import { polled, retryUnlessMissing, streamFed, streamFedUnlessMissing, warm } from './client.ts'
import { prefetchDecision } from './needs.ts'

/** One artifact revision (the latest when `revision` is undefined); polls like the lists. */
export const artifactQuery = (id: string, revision?: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['artifact', id, revision ?? 'latest'],
      queryFn: ({ signal }) => fetchArtifact(id, revision, signal),
    }),
    streamFed,
  )

/** What is new in revision `to`, since `from` or since he last had the document open. */
const artifactChangesQuery = (id: string, to: number, from?: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['artifact', id, 'changes', to, from ?? 'seen'],
      queryFn: ({ signal }) => fetchArtifactChanges(id, to, from, signal),
    }),
    streamFed,
  )

export function useArtifactChanges(id: string, to: number | undefined, from?: number) {
  return useQuery({ ...artifactChangesQuery(id, to ?? 0, from), enabled: to !== undefined })
}

/** One document's plans as they stand now: read apart from the document, which never waits for them; they follow the change stream. */
const artifactPlansQuery = (id: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['artifact-plans', id],
      queryFn: ({ signal }) => fetchArtifactPlans(id, signal),
    }),
    streamFed,
  )

export function useArtifactPlans(id: string) {
  return useQuery(artifactPlansQuery(id))
}

/** `reread` fetches the read again as it mounts, whatever the stream last said: a card reads its artifact as it opens. */
export function useArtifact(id: string, revision?: number, enabled = true, reread = false) {
  return useQuery({ ...artifactQuery(id, revision), enabled, ...(reread ? { refetchOnMount: 'always' as const } : {}) })
}

/** A view's figures, read when it opens and again on the poll; the server serves one reading for 60 seconds. */
const artifactViewQuery = (id: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['artifact-view', id],
      queryFn: ({ signal }) => fetchArtifactView(id, signal),
    }),
    polled,
  )

export function useArtifactView(id: string, enabled: boolean) {
  return useQuery({ ...artifactViewQuery(id), enabled })
}

/** One Issue's page, by number or ref; polls like the lists. An unknown Issue (404) is not retried and not polled. */
const issueQuery = (id: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['issue', id],
      queryFn: ({ signal }) => fetchIssue(id, signal),
      retry: retryUnlessMissing,
    }),
    streamFedUnlessMissing,
  )

export function useIssue(id: string, enabled = true) {
  return useQuery({ ...issueQuery(id), enabled })
}

/** Warms what opening a Decision, an artifact or an Issue reads, on a hover or a focus: the page then opens on data. */
export function prefetchDetail(kind: 'decision' | 'artifact' | 'issue', id: string): void {
  if (kind === 'decision') prefetchDecision(id)
  else if (kind === 'artifact') warm(artifactQuery(id))
  else warm(issueQuery(id))
}
