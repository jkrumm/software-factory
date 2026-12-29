import {
  NOW_WINDOWS,
  type NowWindow,
  type ShippedFilter,
  type ShippedGroup,
  type ShippedLine,
} from '@software-factory/contract'

/** The words and picks of "What came out" (`routes/results.index.tsx`). */

export type SeenFilter = ShippedFilter | 'dropped'

/** The words of the "Seen by" filter. */
export const SEEN_WORDS: Record<SeenFilter, string> = {
  person: 'You or others',
  all: 'All',
  others: 'Others',
  him: 'You',
  library: 'A library',
  agents: 'Agents',
  nobody: 'Nobody',
  notSaid: 'Nobody said',
  unchecked: 'Not checked live',
  dropped: 'Dropped',
}

/** The column of the rows that says who can see a change. */
export const WHO_WORDS: Record<ShippedGroup, string> = {
  others: 'Others',
  him: 'You',
  library: 'A library',
  notSaid: 'Nobody said',
  agents: 'Agents',
  nobody: 'Nobody',
}

/** The heading over the rows. */
export const ROWS_TITLE: Record<SeenFilter, string> = {
  person: 'What you or others can see',
  all: 'What shipped',
  others: 'What others can see',
  him: 'What you can see',
  library: 'For a library',
  agents: 'For agents',
  nobody: 'Nobody sees it',
  notSaid: 'Nobody said',
  unchecked: 'Not checked on the running product',
  dropped: 'Dropped without a change',
}

/** The windows the Overview offers; the reads take more. */
export const PAGE_WINDOWS = ['24h', '7d', '30d'] as const satisfies readonly NowWindow[]
/** The windows of "What came out"; `30d` is only kept where a link of the Overview names it. */
export const RESULT_WINDOWS = ['24h', '7d', '14d', '30d'] as const satisfies readonly NowWindow[]
export type ResultWindow = (typeof RESULT_WINDOWS)[number]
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
export const listOf = (search: ShippedSearch) => ({
  to: '/results' as const,
  search,
})

export interface ShippedSearch {
  window: ResultWindow
  product?: string
  /** an empty one is the page's own pick */
  seenBy?: SeenFilter | ''
  /** words of a title */
  q?: string
  /** a stretch, which stands over the window */
  from?: string
  to?: string
}

/** What the address asks for. */
export interface ShippedAsk {
  window: string
  from: string
  to: string
  product: string
  seenBy: string
  q: string
}

const instant = (text: string): string => (Number.isNaN(Date.parse(text)) ? '' : text)

/** Whether the address names a stretch of its own, which stands over the window. */
export const stretchOf = (ask: Pick<ShippedAsk, 'from' | 'to'>): { from: string; to: string } | null =>
  instant(ask.from) ? { from: ask.from, to: instant(ask.to) } : null

/** The query of `GET /v1/shipped` at `now`. */
export function shippedSearch(ask: ShippedAsk, now: number, cursor: string): string {
  const stretch = stretchOf(ask)
  const window = NOW_WINDOWS.find((one) => one === ask.window) ?? '24h'
  // with nothing picked the page lists what a person can see; a product, a stretch or a search lists every change
  const seenBy = ask.seenBy || (ask.product || stretch || ask.q ? 'all' : 'person')
  const search = new URLSearchParams({
    from: stretch?.from ?? new Date(now - WINDOW_HOURS[window] * 3_600_000).toISOString(),
  })
  if (stretch?.to) search.set('to', stretch.to)
  if (ask.product) search.set('product', ask.product)
  if (seenBy === 'dropped') search.set('outcome', 'dropped')
  else {
    search.set('seenBy', seenBy)
    search.set('order', 'newest')
  }
  if (ask.q) search.set('q', ask.q)
  if (cursor) search.set('cursor', cursor)
  return search.toString()
}

const DAY_MS = 86_400_000
const dayKey = (at: Date): string => `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`

/** The lines of every page read, a run a local day, in the order they arrived (newest first). */
export function daysOf(
  lines: readonly ShippedLine[],
  now: number,
  dateWords: (at: Date) => string,
): { key: string; label: string; lines: ShippedLine[] }[] {
  const names = new Map([
    [dayKey(new Date(now)), 'Today'],
    [dayKey(new Date(now - DAY_MS)), 'Yesterday'],
  ])
  const days = new Map<string, { label: string; lines: ShippedLine[] }>()
  for (const line of lines) {
    const at = new Date(line.at)
    const key = dayKey(at)
    const day = days.get(key) ?? { label: names.get(key) ?? dateWords(at), lines: [] }
    day.lines.push(line)
    days.set(key, day)
  }
  return [...days].map(([key, day]) => ({ key, ...day }))
}

/** Only an address of the web is a link: the lead's words may be a command or anything else. */
export const webAddress = (look: string | null): string | null => (look && /^https?:\/\//i.test(look) ? look : null)
