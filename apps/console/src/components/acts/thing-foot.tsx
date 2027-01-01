import { ActionFoot } from 'basalt-ui/page'
import { footActs } from '@/lib/acts'
import type { ThingRef } from '@/lib/thing'
import { asActions } from './as-actions'
import { useActs } from './context'
import { ThingMore } from './thing-more'
import { useThingActs } from './use-thing-acts'

/** The foot of a panel: the act that leads as its button, the rest in "..." (`footActs`). */
export function ThingFoot({ thing }: { thing: ThingRef }) {
  const { run } = useActs()
  const { acts, asked } = useThingActs(thing)
  if (acts === null) return null
  const ordered = footActs(acts, asked === true)
  if (ordered === null)
    return (
      <div data-slot="action-foot" className="flex w-full justify-end">
        <ThingMore thing={thing} label="More actions" />
      </div>
    )
  return <ActionFoot actions={asActions(ordered, (act) => run(act, thing))} />
}
