import { Button } from 'basalt-ui/ui/button'
import { ArrowCounterClockwiseIcon, ArrowLineUpIcon } from '@phosphor-icons/react'
import { useBuildNext } from '@/queries/now'

/**
 * "Build it next" for one queued change: a row of the list, the panel of a change and later a product's page. Once it is
 * first the words say where it stands and Undo takes it back. An old reading offers neither.
 */
export function BuildNext({
  issue,
  title,
  next,
  words,
  old,
}: {
  issue: string
  title: string
  next: boolean
  /** where it stands, when it is first */
  words: string
  old: boolean
}) {
  const { busy, put, undo } = useBuildNext(issue, title)
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-2" data-testid="build-next">
      {next ? <span className="text-sm text-muted-foreground">{words}</span> : null}
      {old ? null : next ? (
        <Button type="button" variant="ghost" size="sm" data-act disabled={busy} onClick={undo}>
          <ArrowCounterClockwiseIcon />
          Undo
        </Button>
      ) : (
        <Button type="button" variant="secondary" size="sm" data-act disabled={busy} onClick={put}>
          <ArrowLineUpIcon />
          Build it next
        </Button>
      )}
    </div>
  )
}
