import { shotState } from 'basalt-ui/data'
import { useMemo } from 'react'
import { entriesOf, hiddenRows, rowsOf } from '@/lib/artifacts'
import { readingListed, readingRows, toReadRows } from '@/lib/reading-list'
import { useArtifactList, useCollectionList, useIssueCards } from '@/queries/palette'

/** The artifacts as rows, what the default view hides, and the collections with their pages: Reading's list and its panes. */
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
  return { list, collections, rows, hidden, entries, loading: !list.data || !collections.data }
}

/** The For you rows that are new or revised since he read them, as Reading's default view lists them: the Pulse's To read. */
export function useToRead() {
  const data = useReadingData()
  const rows = useMemo(
    () => toReadRows(readingRows(readingListed(data.rows, data.hidden, false), data.entries, data.hidden, {})),
    [data.rows, data.hidden, data.entries],
  )
  return { ...data, toRead: rows }
}
