import type { ChangeView } from '@software-factory/contract'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { ChangeLink, VERDICT_TONE } from '@/components/overview/points'
import { changeId, VERDICT_WORDS, whenWords } from '@/lib/changes'

/** A change's mark in a list: its verdict as a small dot of the same look as on the clock. */
const Mark = ({ change }: { change: ChangeView }) => (
  <span aria-hidden className="flex h-6 shrink-0 items-center">
    <span className={cn('size-2.5 rounded-full border-2', VERDICT_TONE[change.verdict])} />
  </span>
)

/** The changes as lines, newest first: what, its verdict and when. */
export function ChangeList({ changes, label }: { changes: readonly ChangeView[]; label: string }) {
  return (
    <DividedList padding="compact" label={label}>
      {changes.map((change) => (
        <DividedItem key={changeId(change)} className="flex items-start gap-3 text-sm">
          <Mark change={change} />
          <span className="flex min-w-0 flex-col">
            <ChangeLink
              change={change}
              className="min-h-6 pointer-coarse:min-h-11 rounded-sm focus-ring hover:underline"
              label={change.what}
            />
            <span className="text-muted-foreground tabular-nums">
              {VERDICT_WORDS[change.verdict]} · {whenWords(change.at)}
              {change.project ? ` · ${change.project}` : ''}
            </span>
          </span>
        </DividedItem>
      ))}
    </DividedList>
  )
}
