import { createContext, use } from 'react'
import { type SizeClass, usePhone, useSizeClass } from 'basalt-ui/page'

/**
 * The width of the pane a room stands in beside a chat; null on the room's own page. A room lays out by this, never by
 * the window: beside a chat the window says nothing about the room it has.
 */
export const PaneContext = createContext<number | null>(null)

// a pane is no phone: at 1280 the room beside a talk has just under 600 px, and keeps all it shows
const PHONE_PX = 500
const EXPANDED_PX = 1200

export function useRoomSize(): SizeClass {
  const pane = use(PaneContext)
  const window = useSizeClass()
  if (pane === null) return window
  if (pane >= EXPANDED_PX) return 'expanded'
  return pane < PHONE_PX ? 'compact' : 'medium'
}

export function useRoomPhone(): boolean {
  const pane = use(PaneContext)
  const window = usePhone()
  return pane === null ? window : pane < PHONE_PX
}
