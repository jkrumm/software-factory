import { shotState } from 'basalt-ui/data'
import { useMemo } from 'react'
import { entriesOf, hiddenRows, rowsOf } from '@/lib/artifacts'
import { useArtifactList, useCollectionList, useIssueCards } from '@/queries/palette'

/** The artifacts as rows, what the default view hides, and the collections with their pages: what a collection's page reads. */
export function useReadingData() {
  // through shotState, so a design round can draw the empty, loading and error states
  const list = shotState(useArtifactList())
  const collections = shotState(useCollectionList())
  const cards = useIssueCards(true)
  const rows = useMemo(
    () => (list.data ? rowsOf(list.data.artifacts, cards.data?.issues ?? []) : []),
    [list.data, cards.data],
  )
  const hidden = useMemo(() => hiddenRows(rows), [rows])
  const entries = useMemo(() => entriesOf(collections.data?.collections ?? [], rows), [collections.data, rows])
  return { list, collections, rows, hidden, entries, older: list.older, loading: !list.data || !collections.data }
}
