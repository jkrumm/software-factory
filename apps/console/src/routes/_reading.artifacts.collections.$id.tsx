import { createFileRoute } from '@tanstack/react-router'
import { CollectionPane } from '@/components/reading/collection-pane'
import { useReadingData } from '@/components/reading/data'
import { useNow } from 'basalt-ui'

export const Route = createFileRoute('/_reading/artifacts/collections/$id')({ component: CollectionPage })

/** A collection beside the list: its overview page first, then every other page, oldest first. */
function CollectionPage() {
  const { id } = Route.useParams()
  const data = useReadingData()
  const now = useNow(30_000)
  return (
    <CollectionPane
      // keyed, so one collection's pin state and scroll position never show on the next
      key={id}
      entry={data.entries.find((entry) => entry.collection.id === id)}
      loading={data.loading}
      hidden={data.hidden}
      older={data.older}
      now={now}
    />
  )
}
