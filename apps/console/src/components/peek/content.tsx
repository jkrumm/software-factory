import { ArtifactView } from '@/components/artifact-view'
import { NeedPeek } from '@/components/needs/peek'
import { ProductPlan } from '@/components/pulse/product-plan'
import type { Peek } from '@/lib/peek'
import { IssueCard } from './issue-card'

/** What the peek panel shows: an Issue's card, the artifact's own view, or the item that waits, in its narrow form. Its own chunk, fetched when the first peek opens. */
export default function PeekContent({
  peek,
  onChange,
}: {
  peek: Peek
  /** The revision the owner picked inside the panel (the address keeps it, so a reload shows the same). */
  onChange: (next: Peek) => void
}) {
  if (peek.kind === 'need') return <NeedPeek id={peek.id} />
  if (peek.kind === 'plan') {
    return (
      <div className="px-2 pt-2 pb-8">
        <ProductPlan projects={peek.id.split(',')} />
      </div>
    )
  }
  if (peek.kind === 'issue') {
    return (
      <div className="px-4 pt-2 pb-8">
        <IssueCard id={peek.id} />
      </div>
    )
  }
  return (
    <ArtifactView
      id={peek.id}
      revision={peek.revision}
      peek
      onPick={({ revision }) => onChange({ kind: 'artifact', id: peek.id, ...(revision ? { revision } : {}) })}
    />
  )
}
