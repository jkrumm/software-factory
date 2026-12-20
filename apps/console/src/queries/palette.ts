import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchArtifacts, fetchCollections, fetchIssueCards, fetchViewByTitle } from '@/lib/api'
import { WHERE_WE_STAND } from '@/lib/where-we-stand'
import { streamInvalidated, warm } from './client.ts'

/** Every Issue card, open and closed (550 KB at 500 Issues): what the command palette searches. */
const issueCardsQuery = liveQuery(
  queryOptions({ queryKey: ['issue-cards'], queryFn: ({ signal }) => fetchIssueCards(signal) }),
  streamInvalidated,
)
const artifactListQuery = liveQuery(
  queryOptions({ queryKey: ['artifact-list'], queryFn: ({ signal }) => fetchArtifacts(signal) }),
  streamInvalidated,
)
// the key starts with 'artifact-list', so what refreshes the list refreshes this lookup too
const whereWeStandQuery = liveQuery(
  queryOptions({
    queryKey: ['artifact-list', 'where-we-stand'],
    queryFn: ({ signal }) => fetchViewByTitle(WHERE_WE_STAND, signal),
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

export function usePaletteArtifacts(enabled: boolean) {
  return useQuery({ ...artifactListQuery, enabled })
}

/** The artifacts index: the same list the palette searches, kept current by the stream. */
export function useArtifactList() {
  return useQuery(artifactListQuery)
}

/** The newest live "Where we stand" view, asked for by its format and title: the Pulse's action finds it however many artifacts are newer. */
export function useWhereWeStandList() {
  return useQuery(whereWeStandQuery)
}

/** The collections of artifacts, pinned first: the Artifacts page's cards and a collection's own page. */
export function useCollectionList() {
  return useQuery(collectionListQuery)
}

export function prefetchPalette(): void {
  warm(issueCardsQuery)
  warm(artifactListQuery)
}
