import { ActionFoot } from 'basalt-ui/page'
import type { ThingRef } from '@/lib/thing'
import { asActions } from './as-actions'
import { useActs } from './context'
import { useThingActs } from './use-thing-acts'

/** The foot of a panel: the first act that works as its button, the rest in "...". A change that is working leads with Stop. */
export function ThingFoot({ thing }: { thing: ThingRef }) {
  const { run } = useActs()
  const { acts } = useThingActs(thing)
  if (acts === null) return null
  // a working change's Stop leads, the one press it needs; else the first act that works leads, and where none does, asking does
  const stop = acts.find((act) => act.id === 'stop' && act.grey === undefined)
  const first = stop ?? acts.find((act) => act.grey === undefined && act.id !== 'open')
  const ordered = first ? [first, ...acts.filter((act) => act !== first && act.id !== 'open')] : acts
  return <ActionFoot actions={asActions(ordered, (act) => run(act, thing))} />
}
