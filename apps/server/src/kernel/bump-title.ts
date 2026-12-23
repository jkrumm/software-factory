import { LOOP_ACTORS } from './events.ts'

const BUMP_TITLES = [
  /^bump\s+(@?[\w./-]+?)(?:\s+to\s+v?(\d+(?:\.\d+)*).*|\s*)$/i,
  /^(?:upgrade|update)\s+(@?[\w./-]+?)\s+to\s+v?(\d+(?:\.\d+)*).*$/i,
]

/** A title that bumps one package, and the version it names. */
export function bumpOf(title: string): { pkg: string; version: string | null } | null {
  for (const pattern of BUMP_TITLES) {
    const found = pattern.exec(title.trim())
    if (found?.[1]) return { pkg: found[1].toLowerCase(), version: found[2] ?? null }
  }
  return null
}

/** The words a release's bump carries when it fixes an ask of the consumer itself (basalt-ui `scripts/bump-issues.ts`). */
export const OWN_ASK = /fixes its own asks:|own asks, now fixed/i

/** Versions part by part; one with no version is level with any. */
export function compareVersions(a: string | null, b: string | null): number {
  if (a === null || b === null) return 0
  const [x, y] = [a.split('.'), b.split('.')]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = Number(x[i] ?? 0) - Number(y[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** The events that carry words; one under another actor than these is a person's, and such a bump is nobody's to drop unread. */
export const WORD_EVENTS = ['noted', 'amended'] as const

export const carriesWords = (event: { kind: string; actor: string }): boolean =>
  (WORD_EVENTS as readonly string[]).includes(event.kind) && !(LOOP_ACTORS as readonly string[]).includes(event.actor)
