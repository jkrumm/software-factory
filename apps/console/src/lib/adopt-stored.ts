import type { Persisted } from 'basalt-ui'

/**
 * Carries a value this browser stored under the Console's own key, before the store moved to `persisted` (which keeps
 * `basalt:<key>`), into the store: once, while the store holds nothing of its own. The old key is only read, never written,
 * so a store that is set (a choice of the default included) never reads it again.
 */
export function adoptStored<T>(store: Persisted<T>, key: string, parse: (raw: string) => T | undefined): void {
  if (store.isSet()) return
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key)
  } catch {
    return
  }
  const value = raw === null ? undefined : parse(raw)
  if (value !== undefined) store.set(value)
}
