import type { ChangeView } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { useOpenPanel } from '@/components/overview/points'
import { changeId, undoOf, VERDICT_WORDS, whenWords } from '@/lib/changes'
import { useUndoOrder } from '@/queries/now'

/** The changes as rows, newest first: what, its verdict and when; an order still standing has its Undo. */
export function ChangeList({ changes, label }: { changes: readonly ChangeView[]; label: string }) {
  const open = useOpenPanel()
  const undo = useUndoOrder()
  return (
    <RowList
      size={48}
      label={label}
      items={changes.map((change) => {
        const id = changeId(change)
        const order = undoOf(change)
        return {
          key: id,
          // the row lights with the marks of its change
          change: id,
          label: change.what,
          detail: [VERDICT_WORDS[change.verdict], whenWords(change.at), change.project].filter(Boolean).join(' · '),
          href: navTarget(linkOptions({ to: '/results/changes/$id', params: { id } })),
          onClick: open(id),
          ...(order ? { act: { label: order.label, onClick: () => undo.take(order), disabled: undo.busy } } : {}),
        }
      })}
    />
  )
}
