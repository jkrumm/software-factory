import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { useMemo } from 'react'
import { fetchArtifacts, fetchCollections, fetchIssueCards, fetchOlderArtifacts } from '@/lib/api'
import { cursorAfter, type Older, withOlder } from '@/lib/artifacts'
import { streamInvalidated, warm } from './client.ts'
import { prefetchLibrary } from './library.ts'

/** Every Issue card, open and closed (550 KB at 500 Issues): what the command palette searches. */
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

/**
 * What the command palette searches. Only an open palette observes them (`enabled`), so the stream never refetches 550 KB
 * of cards behind a closed one; `prefetchPalette` fills the cache when the page is idle, and an open palette shows that at
 * once and refreshes it once it is stale.
 */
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

export function usePaletteArtifacts(enabled: boolean) {
  return useAllArtifacts(enabled)
}

/** The artifacts index: the same list the palette searches, kept current by the stream. */
export function useArtifactList() {
  return useAllArtifacts(true)
}

/** The collections of artifacts, pinned first: the Artifacts page's cards and a collection's own page. */
export function useCollectionList() {
  return useQuery(collectionListQuery)
}

export function prefetchPalette(): void {
  warm(issueCardsQuery)
  warm(artifactListQuery)
  prefetchLibrary()
}
