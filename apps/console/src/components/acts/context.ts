import { createContext, use } from 'react'
import type { Act } from '@/lib/acts'
import type { ThingRef } from '@/lib/thing'

export interface Acts {
  /** opens the thing's menu at a point of the window */
  open: (ref: ThingRef, at: { x: number; y: number }) => void
  run: (act: Act, ref: ThingRef) => void
}

export const ActsContext = createContext<Acts | null>(null)

export function useActs(): Acts {
  const acts = use(ActsContext)
  if (acts === null) throw new Error('useActs must sit inside an ActsHost')
  return acts
}
