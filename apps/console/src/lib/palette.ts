import { queryWords } from './highlight.ts'
import { peekOf } from './peek.ts'
import { SCREENS } from './screens.ts'
import { PLACES as VIEWED } from './views.ts'

const MAX_COLLECTIONS = 5

export interface CollectionEntry {
  id: string
  title: string
  repo: string
}
export interface CommandEntry {
  id: string
  title: string
  /** more words that find it ("dark" for the dark theme) */
  keywords: string
}

export interface PaletteSource {
  collections: CollectionEntry[]
  /** actions on the thing in view (`contextActions`), shown as "This page" */
  context?: ContextAction[]
}

export interface PaletteResult {
  places: Place[]
  collections: CollectionEntry[]
  context: ContextAction[]
  /** a number was typed: "Open Issue #n" unless what the server found holds that change */
  openNumber: number | null
}

const NUMBER_QUERY = /^#?(\d+)$/

const isWordStart = (text: string, at: number): boolean => at === 0 || /[^a-z0-9]/.test(text.charAt(at - 1))

/**
 * How well `title` answers `query`: every word must occur in the title or in `extra` (words that find it but are not
 * shown). The title starting with the whole query ranks above every word starting a word, which ranks above a plain
 * substring. 0 is no match.
 */
export function textScore(title: string, query: string, extra = ''): number {
  const words = queryWords(query)
  if (words.length === 0) return 0
  const haystack = title.toLowerCase()
  const rest = extra.toLowerCase()
  if (!words.every((word) => haystack.includes(word) || rest.includes(word))) return 0
  if (haystack.startsWith(words.join(' '))) return 300
  const startsWords = words.every((word) => {
    for (let at = haystack.indexOf(word); at !== -1; at = haystack.indexOf(word, at + 1))
      if (isWordStart(haystack, at)) return true
    return false
  })
  return startsWords ? 200 : 100
}

/** Keeps what matches, best first; equal scores keep the order they came in (newest activity first for Issues). */
function rank<T>(items: readonly T[], score: (item: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index, value: score(item) }))
    .filter((entry) => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .map((entry) => entry.item)
}

/** A collection's score: its whole id finds it, else its title by the words; a part of its id finds nothing. */
function collectionScore(id: string, title: string, query: string): number {
  return id.toLowerCase() === queryWords(query).join(' ') ? 300 : textScore(title, query)
}

/** A page of the Console that words name: a view by its name, the first of a place also by the place's. */
export interface Place {
  to: string
  name: string
}

type Named = Place & { also: readonly string[] }

const VIEWS: readonly Named[] = VIEWED.flatMap(({ name: place, views }) =>
  views.map(({ to, name, ...view }, index) =>
    index === 0 ? { to, name: place, also: [name, ...('also' in view ? view.also : [])] } : { to, name, also: [] },
  ),
)

const PLACES: readonly Named[] = [
  { to: '/', name: 'Overview', also: ['Factory'] },
  ...VIEWS,
  ...SCREENS.filter(({ to }) => to !== '/' && !VIEWS.some((view) => view.to === to)).map(({ to, label }) => ({
    to,
    name: label,
    also: [],
  })),
]

/** The places whose name a word starts, best first: what Find puts ahead of everything it searched. */
export function placesFor(query: string): Place[] {
  const score = (place: (typeof PLACES)[number]) =>
    Math.max(...[place.name, ...place.also].map((name) => textScore(name, query)))
  return rank(PLACES, (place) => (score(place) >= 200 ? score(place) : 0)).map(({ to, name }) => ({ to, name }))
}

/** The Issue number a query names when it is only a number, else null. */
function numberOf(query: string): number | null {
  const digits = NUMBER_QUERY.exec(query.trim())?.[1]
  if (digits === undefined) return null
  const n = Number(digits)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * What the palette lists from what it holds for the typed words: places, actions and collections. Everything else is the
 * server's (`GET /v1/find`); what stands there at rest is `lib/find-rows.ts`. A bare number comes back as `openNumber`.
 */
export function searchPalette(query: string, source: PaletteSource): PaletteResult {
  const context = source.context ?? []
  if (queryWords(query).length === 0) return { places: [], collections: [], context, openNumber: null }
  return {
    places: placesFor(query),
    collections: rank(source.collections, (collection) =>
      collectionScore(collection.id, collection.title, query),
    ).slice(0, MAX_COLLECTIONS),
    context: rank(context, (command) => textScore(command.title, query, command.keywords)),
    openNumber: numberOf(query),
  }
}

// -- Words in a text -------------------------------------------------------------------------------------------------

const WORD_EDGE = '[\\p{L}\\p{N}]'

/**
 * The first typed word as the passage writes it: what the document is opened at. The passage is the text around the first
 * word found, so the first place the document holds it is that passage.
 */
export function wordIn(passage: string, query: string): string | undefined {
  return foundWord(passage, query)?.[0]
}

/** The match behind `wordIn`, with where it stands: the one place the whole word is looked up. */
function foundWord(passage: string, query: string): RegExpExecArray | undefined {
  for (const word of queryWords(query).map((typed) => typed.replace(/^-.*|"/g, ''))) {
    if (word === '') continue
    const literal = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const found = new RegExp(`(?<!${WORD_EDGE})${literal}(?!${WORD_EDGE})`, 'iu').exec(passage)
    if (found) return found
  }
  return undefined
}

/** How much of a line stands before the word, so that a narrow row still shows it. */
const LEAD = 20

/** Where the first word stands: whole, else as a part of a longer one (a word still being typed). -1 when not at all. */
function wordStart(text: string, query: string): number {
  const whole = foundWord(text, query)
  if (whole) return whole.index
  const lower = text.toLowerCase()
  const found = queryWords(query)
    .map((word) => lower.indexOf(word))
    .filter((at) => at !== -1)
  return found.length === 0 ? -1 : Math.min(...found)
}

/** `text` from shortly before the first of the words on, cut at a word; unchanged when the word stands near its start. */
export function fromWord(text: string, query: string): string {
  const at = wordStart(text, query)
  if (at <= LEAD) return text
  const space = text.indexOf(' ', at - LEAD)
  return `…${text.slice(space !== -1 && space < at ? space + 1 : at)}`
}

/** A row's title: cut to the word only when the line under it does not show the word either. */
export function titleFor(title: string, detail: string, query: string): string {
  return wordStart(detail, query) === -1 ? fromWord(title, query) : title
}

/** The thing a page or its peek shows. */
export type PaletteView =
  | { type: 'issue'; id: string }
  | { type: 'artifact'; id: string }
  | { type: 'collection'; id: string }
  | { type: 'project'; name: string }

/** The thing in view: a peek wins over the page under it; null on any other page. */
export function viewOf(pathname: string, search: Record<string, unknown>): PaletteView | null {
  const peek = peekOf(search)
  // an item that waits and a product's plan have no actions of their own here: the page under them keeps them
  if (peek && peek.kind !== 'plan') return { type: peek.kind, id: peek.id }
  return pageViewOf(pathname)
}

/** The thing a page's own address names. */
export function pageViewOf(pathname: string): PaletteView | null {
  const [, first, second, third] = pathname.replace(/\/+$/, '').split('/')
  if (!first || !second) return null
  const id = decodeURIComponent(second)
  if (first === 'issues' && /^\d+$/.test(id)) return { type: 'issue', id }
  if (first === 'projects') return { type: 'project', name: id }
  if (first !== 'artifacts') return null
  if (id !== 'collections') return { type: 'artifact', id }
  return third ? { type: 'collection', id: decodeURIComponent(third) } : null
}

/** What the palette knows about the thing in view beyond its id. */
export interface ViewFacts {
  /** `location.origin`, for links */
  origin: string
  /** an Issue's project, when the card list has it */
  repo?: string | null | undefined
  /** the item of Yours that waits on this Issue */
  needItem?: string | null | undefined
  /** a collection's pinned state; null or absent while the list has not loaded */
  pinned?: boolean | null | undefined
}

/** An action on the thing in view; `copy` is the text it puts on the clipboard. */
export interface ContextAction extends CommandEntry {
  copy?: string
}

/** The actions that exist for the thing in view; the palette maps each id to its effect. */
export function contextActions(view: PaletteView | null, facts: ViewFacts): ContextAction[] {
  if (!view) return []
  const link = (title: string, path: string): ContextAction => ({
    id: 'context-copy-link',
    title,
    keywords: 'url share copy',
    copy: `${facts.origin}${path}`,
  })
  const cli = (command: string): ContextAction => ({
    id: 'context-copy-cli',
    title: `Copy CLI command: ${command}`,
    keywords: 'terminal shell copy',
    copy: command,
  })
  if (view.type === 'issue') {
    const n = view.id
    return [
      link(`Copy link to Issue ${n}`, `/issues/${n}`),
      cli(`factory issue show ${n}`),
      ...(facts.repo
        ? [{ id: 'context-chain', title: `Open Issue ${n}'s project in Work`, keywords: `chain ${facts.repo}` }]
        : []),
      ...(facts.needItem
        ? [{ id: 'context-answer', title: `Answer Issue ${n}`, keywords: 'yours needs you reply' }]
        : []),
    ]
  }
  if (view.type === 'artifact')
    return [
      link('Copy link to this artifact', `/artifacts/${encodeURIComponent(view.id)}`),
      cli(`factory artifact show ${view.id}`),
    ]
  if (view.type === 'collection')
    return [
      ...(facts.pinned === null || facts.pinned === undefined
        ? []
        : [
            {
              id: 'context-pin',
              title: facts.pinned ? 'Unpin collection' : 'Pin collection',
              keywords: 'pin unpin',
            },
          ]),
      link('Copy link to this collection', `/artifacts/collections/${encodeURIComponent(view.id)}`),
    ]
  const name = view.name
  return [
    { id: 'context-chain', title: `Open ${name} in Work`, keywords: 'chain graph issues list' },
    link(`Copy link to ${name}`, `/projects/${encodeURIComponent(name)}`),
    cli(`factory plan show ${name}`),
  ]
}
