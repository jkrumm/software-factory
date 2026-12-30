import type { QueryClient, QueryKey } from '@tanstack/react-query'

/** The answers that are one opened thing (a chat, an Issue, a document, a picture): large, and more with every one opened. */
const DETAIL_ROOTS = [
  'artifact',
  'issue',
  'story',
  'screen',
  'tree',
  'spans',
  'chat',
  'thread',
  'ship-picture',
] as const

/** How long one stays in memory after nothing on screen uses it: going back and forth stays instant. */
export const DETAIL_KEEP_MS = 60 * 60 * 1000

/** A detail stays out of the stored snapshot; so do the older pages of a list, which would not fit localStorage. */
export const isDetail = (key: QueryKey): boolean =>
  (DETAIL_ROOTS as readonly string[]).includes(String(key[0])) || key[1] === 'older'

/** Gives the details their own gcTime. Call before any query exists: a query keeps the longest time it was ever given. */
export function keepDetailsShort(client: QueryClient): void {
  for (const key of [...DETAIL_ROOTS.map((root) => [root]), ['artifact-list', 'older']]) {
    client.setQueryDefaults(key, { gcTime: DETAIL_KEEP_MS })
  }
}
