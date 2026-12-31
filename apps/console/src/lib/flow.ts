import { REASON_COUNTS } from '@software-factory/contract'

/** An Issue's place in the three counts, or `closed` for one that is done, dropped, healed or cancelled lately. */
const STATE_KEYS = [...REASON_COUNTS, 'closed'] as const
export type StateKey = (typeof STATE_KEYS)[number]

/** What the list can be opened on: one of the three counts, or what closed lately. */
export type ListState = StateKey

/** The list a stored state, or a word an old link carries, opens. */
const LEGACY_STATE: Readonly<Record<string, ListState>> = {
  working: 'inWork',
  waiting: 'inWork',
  queued: 'notStarted',
  settling: 'notStarted',
  watching: 'checking',
  running: 'inWork',
}

/** A `state` search value that names a list, or undefined; the names of an old link read as the count that replaced them. */
export const listStateOf = (value: unknown): ListState | undefined =>
  STATE_KEYS.find((key) => key === value) ??
  (typeof value === 'string' && Object.hasOwn(LEGACY_STATE, value) ? LEGACY_STATE[value] : undefined)

/** `issue_12` is Issue 12. */
export const numberOf = (id: string): number => Number(id.replace(/^issue_/, ''))

/** "2 decision, 1 review": counts by word, biggest first; null counts as `none`. */
export function countWords(words: readonly (string | null)[], none: string): string {
  const counts = new Map<string, number>()
  for (const word of words) {
    const key = (word ?? none).replaceAll('_', ' ')
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([word, n]) => `${n} ${word}`)
    .join(', ')
}
