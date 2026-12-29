import { type FindHit, NOW_WORDS } from '@software-factory/contract'
import type { PaletteView } from './palette.ts'
import type { RecentEntry, RecentType } from './recent.ts'
import { SCREENS, type ScreenTarget } from './screens.ts'

/** What Find shows before a word is typed: what he opened last, and the places. */

const KIND_WORD: Record<RecentType, string> = {
  issue: 'Change',
  artifact: 'Document',
  collection: 'Collection',
  project: 'Project',
  product: 'Product',
  chat: 'Chat',
}

/** What names the things he visited; a thing that no list names keeps its reference. */
export interface VisitNames {
  /** by the change's number */
  changes: ReadonlyMap<string, FindHit>
  /** by the artifact's id */
  documents: ReadonlyMap<string, FindHit>
  /** open chats by their number */
  chats: ReadonlyMap<string, { title: string; product: string | null; asks: boolean }>
  collections: ReadonlyMap<string, string>
  /** product id or slug to its name */
  products: ReadonlyMap<string, string>
}

export interface AgainRow {
  type: RecentType
  id: string
  title: string
  /** what it is and whose: "Chat, Argo" */
  note: string
  /** its state where that asks for him or says more than a time, else when he opened it */
  state: string | null
  at: number
}

function named(entry: RecentEntry, names: VisitNames): Pick<AgainRow, 'title' | 'note' | 'state'> {
  const word = KIND_WORD[entry.type]
  const of = (product: string | null | undefined): string =>
    product ? `${word}, ${names.products.get(product) ?? product}` : word
  if (entry.type === 'issue' || entry.type === 'artifact') {
    const hit = (entry.type === 'issue' ? names.changes : names.documents).get(entry.id)
    const fallback = entry.type === 'issue' ? `Change #${entry.id}` : `Document ${entry.id}`
    return {
      title: hit?.title ?? fallback,
      note: of(hit?.product),
      state: entry.type === 'issue' ? (hit?.state ?? null) : null,
    }
  }
  if (entry.type === 'chat') {
    const chat = names.chats.get(entry.id)
    return {
      title: chat?.title ?? `Chat ${entry.id}`,
      note: of(chat?.product),
      state: chat?.asks ? 'asks you' : null,
    }
  }
  if (entry.type === 'collection')
    return { title: names.collections.get(entry.id) ?? `Collection ${entry.id}`, note: word, state: null }
  const title = entry.type === 'product' ? (names.products.get(entry.id) ?? entry.id) : entry.id
  return { title, note: word, state: null }
}

/** The things he opened last, newest first, without the one in view: Enter brings back the one before. */
export function againRows(
  recent: readonly RecentEntry[],
  names: VisitNames,
  inView: PaletteView | { type: 'chat' | 'product'; id: string } | null,
): AgainRow[] {
  const here = inView === null ? null : `${inView.type}-${'id' in inView ? inView.id : inView.name}`
  return recent
    .filter((entry) => `${entry.type}-${entry.id}` !== here)
    .map((entry) => ({ type: entry.type, id: entry.id, at: entry.at, ...named(entry, names) }))
}

/** The figures a place is listed with; null: not read, and the place stands without one. */
export interface PlaceFigures {
  atWork: number | null
  queued: number | null
  shipped: number | null
  yours: { count: number; minutes: number } | null
  chats: number | null
  /** what holds the factory back */
  limit: string | null
  /** documents that ask for him */
  asks: number | null
}

export interface GoRow {
  to: ScreenTarget
  name: string
  figure: string | null
  /** the chord as it is typed: "G O" */
  keys: string
}

const counted = (n: number | null, words: string): string | null => (n === null ? null : `${n} ${words}`)

const PLACE_ROWS: ReadonlyArray<{ to: ScreenTarget; name: string; figure: (f: PlaceFigures) => string | null }> = [
  { to: '/', name: 'Overview', figure: (f) => counted(f.atWork, NOW_WORDS.atWork.word) },
  {
    to: '/yours',
    name: 'Yours',
    figure: ({ yours }) =>
      yours && (yours.count === 0 ? 'nothing waits' : `${yours.count} to do, ${yours.minutes} min`),
  },
  { to: '/work', name: 'Work', figure: (f) => counted(f.queued, NOW_WORDS.queued.word) },
  { to: '/results', name: 'Results', figure: (f) => counted(f.shipped, `${NOW_WORDS.shipped.word} in 24 h`) },
  { to: '/limits', name: 'Limits', figure: (f) => f.limit },
  { to: '/documents', name: 'Documents', figure: (f) => counted(f.asks, 'for you') },
  { to: '/chats', name: 'All chats', figure: (f) => counted(f.chats, 'open') },
]

/** Every place of the Console with its one figure and its keys. */
export function goRows(figures: PlaceFigures): GoRow[] {
  return PLACE_ROWS.map(({ to, name, figure }) => {
    const key = SCREENS.find((screen) => screen.to === to)?.key
    return { to, name, figure: figure(figures), keys: key === undefined ? '' : `G ${key}` }
  })
}
