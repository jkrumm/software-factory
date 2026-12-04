import { persisted, setScheme } from 'basalt-ui'
import { z } from 'zod'
import { adoptStored } from './adopt-stored.ts'

export type ThemePreference = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

const DARK_QUERY = '(prefers-color-scheme: dark)'

/** The owner's choice, `system` included, so a choice once made is never read again from the key it had before (`public/theme-init.js` reads both). */
const preference = persisted<ThemePreference>('console-theme', {
  version: 1,
  initial: 'system',
  schema: z.enum(['system', 'light', 'dark']),
})
adoptStored(preference, 'console-theme', (raw) => (raw === 'light' || raw === 'dark' ? raw : undefined))

const resolveTheme = (choice: ThemePreference, osPrefersDark: boolean): Theme =>
  choice === 'system' ? (osPrefersDark ? 'dark' : 'light') : choice

const listeners = new Set<(theme: Theme) => void>()

/** The theme the Console shows now: what an artifact's frame is told. */
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

/** Calls `listener` with the resolved theme each time it changes (the toggle, or the system while the preference is `system`). */
export function onThemeChange(listener: (theme: Theme) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The Console's `dark:` variant reads `data-theme`, so `system` is applied as the scheme it resolves to, never as `auto`. */
function apply(choice: ThemePreference) {
  const before = currentTheme()
  setScheme(resolveTheme(choice, matchMedia(DARK_QUERY).matches), { persist: false })
  if (before !== currentTheme()) for (const listener of listeners) listener(currentTheme())
}

/** Sets `data-theme` before first render and follows the OS while the preference is `system`. */
export function initTheme() {
  apply(preference.get())
  matchMedia(DARK_QUERY).addEventListener('change', () => apply(preference.get()))
}

export function setThemePreference(choice: ThemePreference) {
  preference.set(choice)
  apply(choice)
}
