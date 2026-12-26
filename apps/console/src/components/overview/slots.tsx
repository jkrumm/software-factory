import { Section } from 'basalt-ui/page'
import type { ReactNode } from 'react'

/** The places of the right column, in their order; the names a later row fills. */
const SLOTS = [
  { id: 'look', title: 'Look at' },
  { id: 'yours', title: 'Yours' },
  { id: 'settled', title: 'Settled without you' },
  { id: 'broken', title: 'Went wrong' },
  { id: 'ask', title: 'Ask' },
] as const

export type SlotId = (typeof SLOTS)[number]['id']
export type SlotNodes = Partial<Record<SlotId, ReactNode>>

/** Draws the filled slots, in the order of `only` (the column's own by default); an empty slot is not drawn. */
export function Slots({ nodes, only = SLOTS.map((slot) => slot.id) }: { nodes: SlotNodes; only?: readonly SlotId[] }) {
  return only.flatMap((id) => {
    const slot = SLOTS.find((candidate) => candidate.id === id)
    const node = nodes[id]
    return slot && node
      ? [
          <div key={id} data-slot-id={id} className="min-w-0">
            <Section title={slot.title}>{node}</Section>
          </div>,
        ]
      : []
  })
}
