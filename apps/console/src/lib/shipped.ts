import { NOW_WINDOWS, type NowWindow, type ShippedGroup, type ShippedLine } from '@software-factory/contract'

/** The words of the list behind "shipped" (`routes/results.index.tsx`). */

export const SEEN_WORDS: Record<ShippedGroup, string> = {
  others: 'Others can see it',
  him: 'You can see it',
  library: 'Users of a library can see it',
  notSaid: 'Not said who sees it',
  agents: 'Only agents see it',
  nobody: 'Nobody sees it',
}

/** The windows a page's control offers; the reads take more. */
export const PAGE_WINDOWS = ['24h', '7d', '30d'] as const satisfies readonly NowWindow[]
export type PageWindow = (typeof PAGE_WINDOWS)[number]

export const WINDOW_PHRASE: Record<NowWindow, string> = {
  '24h': 'in the last 24 hours',
  '7d': 'in the last 7 days',
  '14d': 'in the last 14 days',
  '30d': 'in the last 30 days',
}

const WINDOW_HOURS: Record<NowWindow, number> = { '24h': 24, '7d': 7 * 24, '14d': 14 * 24, '30d': 30 * 24 }

/**
 * The link from another page to the list a number counted: exactly this address, as a step of history. A filter's own
 * `link()` would replace the step and carry the page's other keys (the Overview's window) along.
 */
export const listOf = (search: {
  window: PageWindow
  product?: string
  seenBy?: ShippedGroup
  /** a stretch, which stands over the window */
  from?: string
  to?: string
}) => ({
  to: '/results' as const,
  search,
})

/** What the address asks for. */
export interface ShippedAsk {
  window: string
  from: string
  to: string
  product: string
  seenBy: string
}

const instant = (text: string): string => (Number.isNaN(Date.parse(text)) ? '' : text)

/** Whether the address names a stretch of its own, which stands over the window. */
export const stretchOf = (ask: Pick<ShippedAsk, 'from' | 'to'>): { from: string; to: string } | null =>
  instant(ask.from) ? { from: ask.from, to: instant(ask.to) } : null

/** The query of `GET /v1/shipped` at `now`. */
export function shippedSearch(ask: ShippedAsk, now: number, cursor: string): string {
  const stretch = stretchOf(ask)
  const window = NOW_WINDOWS.find((one) => one === ask.window) ?? '24h'
  const search = new URLSearchParams({
    from: stretch?.from ?? new Date(now - WINDOW_HOURS[window] * 3_600_000).toISOString(),
  })
  if (stretch?.to) search.set('to', stretch.to)
  if (ask.product) search.set('product', ask.product)
  if (ask.seenBy) search.set('seenBy', ask.seenBy)
  if (cursor) search.set('cursor', cursor)
  return search.toString()
}

/** The lines of every page read, in their groups and in the order they arrived. */
export function groupsOf(lines: readonly ShippedLine[]): { group: ShippedGroup; lines: ShippedLine[] }[] {
  const groups = new Map<ShippedGroup, ShippedLine[]>()
  for (const line of lines) {
    const group = line.seenBy ?? 'notSaid'
    groups.set(group, [...(groups.get(group) ?? []), line])
  }
  return [...groups].map(([group, of]) => ({ group, lines: of }))
}

/** Only an address of the web is a link: the lead's words may be a command or anything else. */
export const webAddress = (look: string | null): string | null => (look && /^https?:\/\//i.test(look) ? look : null)
