// The hour he pointed at stays while he goes to another page, until Esc: a thin rule on the charts there and words in the
// head. Kept in memory: a reload lets it go.

export interface HeldHour {
  from: Date
  to: Date
}

let held: HeldHour | null = null
const listeners = new Set<() => void>()

const publish = (next: HeldHour | null) => {
  if (held === next) return
  held = next
  for (const listener of listeners) listener()
}

export const holdHour = (hour: HeldHour) => publish(hour)
export const releaseHour = () => publish(null)
export const heldHour = () => held
export function subscribeHeldHour(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
