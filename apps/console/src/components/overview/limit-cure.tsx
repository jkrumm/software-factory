import type { BottleneckModel } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { BuildNext } from '@/components/overview/build-next'
import { Part } from '@/components/overview/part'
import { fastFilters } from '@/lib/filters'
import { cureSentence } from '@/lib/limit-room'
import type { Reading } from '@/lib/sealed'
import { useBuildNext } from '@/queries/now'

/** "Against it", one line: the cure, where it stands, its button where it can be built or taken back, and what was tried. */
export function LimitCureLine({ reading }: { reading: Reading<BottleneckModel> }) {
  return (
    <Part name="cure" reading={reading} height={40} stamp={false}>
      {(model, { old }) => (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 border-y border-border py-2 text-sm">
          <span className="text-muted-foreground">Against it</span>
          <CureRow cure={model.cure} past={false} old={old} />
          <Link
            to="/results/fast"
            search={fastFilters.field.open.link('changes').search}
            className="ml-auto inline-flex items-center rounded-sm underline focus-ring pointer-coarse:min-h-11"
          >
            Tried before
          </Link>
        </div>
      )}
    </Part>
  )
}

/** The cure itself. The factory starts it on its own: a button only where he took its place back, or for a past hour. */
export function CureRow({ cure, past, old }: { cure: BottleneckModel['cure']; past: boolean; old: boolean }) {
  const sentence = cureSentence(cure, useNow(30_000))
  if (cure === null) return <p>Nothing is to repair here.</p>
  if (cure === 'none') return <p>{sentence}.</p>
  return (
    <>
      <p className="min-w-0">
        <span className="font-medium">{cure.title}</span> <span className="text-muted-foreground">{sentence}</span>
      </p>
      {cure.state === 'next' && !old ? <Undo issue={cure.issue} title={cure.title} /> : null}
      {cure.state === 'waiting' && (cure.undone || past) ? (
        <BuildNext issue={cure.issue} title={cure.title} next={false} words="" old={old} />
      ) : null}
    </>
  )
}

function Undo({ issue, title }: { issue: string; title: string }) {
  const { busy, undo } = useBuildNext(issue, title)
  return (
    <Button type="button" variant="ghost" size="sm" data-act disabled={busy} onClick={undo}>
      <ArrowCounterClockwiseIcon />
      Undo
    </Button>
  )
}
