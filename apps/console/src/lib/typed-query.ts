/**
 * The words typed in the command palette, kept where its caller can watch them: basalt's palette hands them to `groups`
 * only, which is called while it renders, so a change is told afterwards.
 */
export interface TypedQuery {
  note: (words: string) => void
  subscribe: (listener: () => void) => () => void
  get: () => string
}

export function createTypedQuery(): TypedQuery {
  let words = ''
  let next = ''
  const listeners = new Set<() => void>()
  return {
    note(typed) {
      if (typed === next) return
      next = typed
      queueMicrotask(() => {
        if (words === next) return
        words = next
        for (const listener of listeners) listener()
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: () => words,
  }
}
