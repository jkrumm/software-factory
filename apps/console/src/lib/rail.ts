import { persisted } from 'basalt-ui'
import { useSizeClass } from 'basalt-ui/page'
import { useSyncExternalStore } from 'react'

/** The name basalt's shell keeps the rail's fold under. */
export const RAIL_KEY = 'console-rail'

// the shell's own store: one key is one store. Unset, the rail is open from 1200 px and icons below
const fold = persisted<boolean>(RAIL_KEY, { version: 1, initial: false })
const stored = (): boolean | null => (fold.isSet() ? fold.get() : null)

/** Whether the open rail stands beside the page, so what it lists needs no second place. */
export function useRailOpen(): boolean {
  const size = useSizeClass()
  const folded = useSyncExternalStore((changed) => fold.subscribe(changed), stored)
  if (size === 'compact') return false
  return folded === null ? size === 'expanded' : !folded
}
