import { useCallback, useSyncExternalStore } from 'react'

/**
 * Words still being written, kept above the part of a page that can remount: the artifact view switches between side by
 * side and stacked, which builds its panes anew, and a draft in a component's own state went with them. A draft is a
 * string under a key; `undefined` is no draft. The store lives as long as its owner (the artifact view, keyed by artifact).
 */
export interface Drafts {
  get: (key: string) => string | undefined
  set: (key: string, value: string | undefined) => void
  subscribe: (listener: () => void) => () => void
}

export function createDrafts(): Drafts {
  const values = new Map<string, string>()
  const listeners = new Set<() => void>()
  return {
    get: (key) => values.get(key),
    set: (key, value) => {
      if (values.get(key) === value) return
      if (value === undefined) values.delete(key)
      else values.set(key, value)
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** One draft as state: only the component that reads a key renders when it changes. */
export function useDraft(drafts: Drafts, key: string): [string | undefined, (value: string | undefined) => void] {
  const value = useSyncExternalStore(drafts.subscribe, () => drafts.get(key))
  const set = useCallback((next: string | undefined) => drafts.set(key, next), [drafts, key])
  return [value, set]
}
