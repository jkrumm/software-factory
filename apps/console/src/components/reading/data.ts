import { useMemo } from 'react'
import { entriesOf, hiddenRows, rowsOf } from '@/lib/artifacts'
import { useArtifactList, useCollectionList, useIssueCards } from '@/queries/palette'

/** The artifacts as rows, what the default view hides, and the collections with their pages: Reading's list and its panes. */
export function useReadingData() {
  const list = useArtifactList()
  const collections = useCollectionList()
  const cards = useIssueCards(true)
  const rows = useMemo(
    () => (list.data ? rowsOf(list.data.artifacts, cards.data?.issues ?? []) : []),
    [list.data, cards.data],
  )
  const hidden = useMemo(() => hiddenRows(rows), [rows])
  const entries = useMemo(() => entriesOf(collections.data?.collections ?? [], rows), [collections.data, rows])
  return { list, collections, rows, hidden, entries, loading: !list.data || !collections.data }
}
