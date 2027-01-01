import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useMemo } from 'react'
import { fetchArtifacts, fetchCollections, fetchIssueCards, fetchOlderArtifacts } from '@/lib/api'
import { cursorAfter, type Older, withOlder } from '@/lib/artifacts'
import { streamInvalidated } from './client.ts'

/** Every Issue card, open and closed (550 KB at 500 Issues). */
const issueCardsQuery = liveQuery(
  queryOptions({ queryKey: ['issue-cards'], queryFn: ({ signal }) => fetchIssueCards(signal) }),
  streamInvalidated,
)
const artifactListQuery = liveQuery(
  queryOptions({ queryKey: ['artifact-list'], queryFn: ({ signal }) => fetchArtifacts(signal) }),
  streamInvalidated,
)
/** Everything behind the newest page, keyed by where that page ends, so a new filing reads it again from there. */
const olderArtifactsQuery = (cursor: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['artifact-list', 'older', cursor],
      queryFn: ({ signal }) => fetchOlderArtifacts(cursor, signal),
      placeholderData: keepPreviousData,
      // each new cursor is a new key holding the whole history: the one it replaces is dropped, not kept the global week
      gcTime: 60_000,
    }),
    streamInvalidated,
  )

export const collectionListQuery = liveQuery(
  queryOptions({ queryKey: ['artifact-collections'], queryFn: ({ signal }) => fetchCollections(signal) }),
  streamInvalidated,
)

/** Every Issue card, for the documents list: what a document belongs to. */
export function useIssueCards(enabled: boolean) {
  return useQuery({ ...issueCardsQuery, enabled })
}

/**
 * Every artifact: the newest page first, which is all a first paint waits for, and the older ones behind it. `data` holds
 * what has arrived; `older` says whether that is all.
 */
function useAllArtifacts(enabled: boolean) {
  const newest = useQuery({ ...artifactListQuery, enabled })
  const cursor = newest.data ? cursorAfter(newest.data.artifacts) : null
  const rest = useQuery({ ...olderArtifactsQuery(cursor ?? ''), enabled: enabled && cursor !== null })
  const data = useMemo(
    () => newest.data && { artifacts: withOlder(newest.data.artifacts, rest.data ?? []) },
    [newest.data, rest.data],
  )
  const older: Older = cursor === null ? 'done' : rest.data ? 'done' : rest.isError ? 'failed' : 'loading'
  return { ...newest, data, older }
}

/** The artifacts index, kept current by the stream. */
export function useArtifactList() {
  return useAllArtifacts(true)
}

/** The collections of artifacts, pinned first: the Artifacts page's cards and a collection's own page. */
export function useCollectionList() {
  return useQuery(collectionListQuery)
}
