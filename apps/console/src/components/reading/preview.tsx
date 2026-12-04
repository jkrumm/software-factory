import { useNavigate } from '@tanstack/react-router'
import { lazy, Suspense, useState } from 'react'
import { PaneSkeleton } from '@/components/reading/pane-skeleton'
import { CollectionPane } from '@/components/reading/collection-pane'
import type { useReadingData } from '@/components/reading/data'
import { EmptyState } from '@/components/page'
import { type Endeavour, idOfKey } from '@/lib/reading-list'
import { useWidth } from '@/lib/width'

// the artifact view (markdown, the annotation panel) is a chunk of its own, as for the artifact route and the peek
const ArtifactView = lazy(() => import('@/components/artifact-view').then((m) => ({ default: m.ArtifactView })))

/**
 * What the pane shows before the reader picks: the first item of the list, read without a mark. It is drawn only where
 * the pane is on screen (beside the list), never behind a phone's list.
 */
export function Preview({
  first,
  data,
  endeavours,
  now,
  filtered,
}: {
  first: string | undefined
  data: ReturnType<typeof useReadingData>
  endeavours: readonly Endeavour[]
  now: number
  /** a kind or project filter is on, so an empty list is the filters' */
  filtered: boolean
}) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const visible = useWidth(frame) > 0
  const navigate = useNavigate()
  // the item stays while the list moves under the reader (a mark, a new revision)
  const [kept, setKept] = useState(first)
  if (kept === undefined && first !== undefined) setKept(first)
  const chosen = kept === undefined ? null : idOfKey(kept)
  return (
    <div ref={setFrame} className="h-full">
      {!visible ? null : chosen === null ? (
        data.loading ? (
          <PaneSkeleton />
        ) : filtered ? (
          // the list states what the filters hide, once; the pane holds its place with a dash
          <p className="p-6 text-muted-foreground">—</p>
        ) : (
          <EmptyState
            title="Nothing to read"
            cause="A Spec, Concept or Report shows here as soon as a lead hands one over."
          />
        )
      ) : chosen.kind === 'artifact' ? (
        <Suspense fallback={<PaneSkeleton />}>
          <ArtifactView
            id={chosen.id}
            revision={undefined}
            glance
            onPick={(search) => void navigate({ to: '/artifacts/$id', params: { id: chosen.id }, search })}
          />
        </Suspense>
      ) : (
        <CollectionPane
          entry={data.entries.find((entry) => entry.collection.id === chosen.id)}
          loading={data.loading}
          hidden={data.hidden}
          endeavour={endeavours.find((e) => e.id === `collection:${chosen.id}`)}
          now={now}
          glance
        />
      )}
    </div>
  )
}
