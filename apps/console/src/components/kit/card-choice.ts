import { externalField, type ControlHandle } from 'basalt-ui'
import { useState } from 'react'

/**
 * A choice that is one card's own and lives as long as the card, as the handle its header control binds to
 * (`filterSlot([spec(handle, label, { as: 'segmented' })])`).
 */
export function useCardChoice<T extends string>(
  key: string,
  initial: T,
  options: readonly { value: T; label: string }[],
): ControlHandle<T> & { readonly scope: 'widget' } {
  const [handle] = useState(() => {
    let value = initial
    const listeners = new Set<() => void>()
    const store = {
      get: () => value,
      set: (next: T) => {
        value = next
        for (const listener of listeners) listener()
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    }
    return Object.assign(externalField(store, { key, kind: 'enum', fallback: initial, options }), {
      scope: 'widget' as const,
    })
  })
  return handle
}
