import type { ArtifactSearch, LibraryModel } from '@software-factory/contract'
import { GLOBAL_PATH } from './artifact.ts'
import { queryWords } from './highlight.ts'
import { peekOf } from './peek.ts'
import type { RecentEntry } from './recent.ts'

/** How many Issues the palette lists. */
export const MAX_ISSUES = 8
const MAX_OTHERS = 5
/** Issues shown for an empty query: the most recently active open ones. */
const RECENT_ISSUES = 5

export interface IssueEntry {
  number: number
  title: string
  repo: string
  kind: string | null
  state: string
  /** ISO time of the last activity */
  updatedAt: string
}
export interface ProjectEntry {
  name: string
  open: number
}
export interface ArtifactEntry {
  id: string
  title: string
  kind: string
}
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
  issues: IssueEntry[]
  projects: ProjectEntry[]
  artifacts: ArtifactEntry[]
  collections: CollectionEntry[]
  /** actions on the thing in view (`contextActions`), shown as "This page" */
  context?: ContextAction[]
}

export interface PaletteResult {
  issues: IssueEntry[]
  projects: ProjectEntry[]
  artifacts: ArtifactEntry[]
  collections: CollectionEntry[]
  context: ContextAction[]
  /** a number was typed and no listed Issue has it: the row "Open Issue #n" still opens it */
  openNumber: number | null
  /** the query is a project's whole name: that project leads the list and is what Enter opens, ahead of Issues whose titles start with it */
  projectFirst: boolean
  /** the last visited things, newest first, resolved to titles; empty for a query */
  recent: RecentRow[]
}

/** A visited thing as the palette shows it: its title when the loaded lists know it, else its reference. */
export interface RecentRow extends RecentEntry {
  title: string
  reference: string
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

/** An Issue's score: its exact number first, a number prefix next, then its title; 0 is no match. */
export function issueScore(issue: IssueEntry, query: string): number {
  const asNumber = NUMBER_QUERY.exec(query.trim())
  const digits = asNumber?.[1]
  if (digits !== undefined) {
    const number = String(issue.number)
    if (number === digits) return 1000
    if (number.startsWith(digits)) return 400
  }
  return textScore(issue.title, query)
}

/** Keeps what matches, best first; equal scores keep the order they came in (newest activity first for Issues). */
function rank<T>(items: readonly T[], score: (item: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index, value: score(item) }))
    .filter((entry) => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .map((entry) => entry.item)
}

/** An artifact's or collection's score: its whole id finds it, else its title by the words; a part of its id finds nothing. */
function documentScore(id: string, title: string, query: string): number {
  return id.toLowerCase() === queryWords(query).join(' ') ? 300 : textScore(title, query)
}

const byRecent = (a: IssueEntry, b: IssueEntry): number => b.updatedAt.localeCompare(a.updatedAt)

function resolveRecent(recent: readonly RecentEntry[], source: PaletteSource): RecentRow[] {
  return recent.map((entry): RecentRow => {
    if (entry.type === 'issue') {
      const found = source.issues.find((issue) => String(issue.number) === entry.id)
      return { ...entry, title: found?.title ?? `Issue #${entry.id}`, reference: `#${entry.id}` }
    }
    if (entry.type === 'artifact') {
      const found = source.artifacts.find((artifact) => artifact.id === entry.id)
      return { ...entry, title: found?.title ?? `Artifact ${entry.id}`, reference: entry.id }
    }
    if (entry.type === 'collection') {
      const found = source.collections.find((collection) => collection.id === entry.id)
      return { ...entry, title: found?.title ?? `Collection ${entry.id}`, reference: entry.id }
    }
    const found = source.projects.find((project) => project.name === entry.id)
    return { ...entry, title: entry.id, reference: found ? `${found.open} open` : '' }
  })
}

/** The Issue number a query names when it is only a number, else null. */
export function numberOf(query: string): number | null {
  const digits = NUMBER_QUERY.exec(query.trim())?.[1]
  if (digits === undefined) return null
  const n = Number(digits)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * What the palette lists. An empty query shows the recent visits first, the actions on the page in view, the five most
 * recently active open Issues that are not already recent; a query ranks each kind by its score
 * (see `textScore`, `issueScore`) and lists at most eight Issues. A bare number no Issue in the list
 * has comes back as `openNumber`, so an Issue by number opens before the list has loaded.
 */
export function searchPalette(
  query: string,
  source: PaletteSource,
  recent: readonly RecentEntry[] = [],
): PaletteResult {
  const context = source.context ?? []
  if (queryWords(query).length === 0) {
    const seen = new Set(recent.filter((entry) => entry.type === 'issue').map((entry) => entry.id))
    const open = source.issues
      .filter((issue) => issue.state !== 'closed' && !seen.has(String(issue.number)))
      .sort(byRecent)
    return {
      issues: open.slice(0, RECENT_ISSUES),
      projects: [],
      artifacts: [],
      collections: [],
      context,
      openNumber: null,
      projectFirst: false,
      recent: resolveRecent(recent, source),
    }
  }
  const issues = rank(source.issues, (issue) => issueScore(issue, query))
  const number = numberOf(query)
  const projects = rank(source.projects, (project) => textScore(project.name, query)).slice(0, MAX_OTHERS)
  const named = query.trim().toLowerCase()
  return {
    issues: issues.slice(0, MAX_ISSUES),
    projects,
    artifacts: rank(source.artifacts, (artifact) => documentScore(artifact.id, artifact.title, query)).slice(
      0,
      MAX_OTHERS,
    ),
    collections: rank(source.collections, (collection) => documentScore(collection.id, collection.title, query)).slice(
      0,
      MAX_OTHERS,
    ),
    context: rank(context, (command) => textScore(command.title, query, command.keywords)),
    openNumber: number !== null && !source.issues.some((issue) => issue.number === number) ? number : null,
    projectFirst: projects[0]?.name.toLowerCase() === named,
    recent: [],
  }
}

// -- Documents by their text -------------------------------------------------------------------------------------------

export type SearchHit = ArtifactSearch['results'][number]

export const MAX_DOCUMENTS = 8
export const MAX_COMMENTS = 4

export interface DocumentRow {
  id: string
  title: string
  /** the product it belongs to; empty when unknown */
  product: string
  /** the text around the words; empty for a title match the text search did not return */
  passage: string
  /** the words to open it at; absent when the passage does not hold them */
  at?: string
}

export interface CommentRow {
  /** the comment's id */
  id: string
  document: string
  documentTitle: string
  comment: string
  /** ISO time he made it */
  madeAt: string
  at?: string
}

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

/** A passage without the heading it repeats at its start: the row's title says it already. */
const withoutHeading = (passage: string, title: string): string =>
  passage.startsWith(title) ? passage.slice(title.length).trimStart() : passage

/**
 * The documents of a text search: first the ones whose title starts with the words (also before the words are whole, which
 * the text search does not find), then the text search's own order. A hit only a comment of his made is his comment's row,
 * not the document's.
 */
export function documentRows(
  query: string,
  artifacts: readonly ArtifactEntry[],
  hits: readonly SearchHit[],
): DocumentRow[] {
  const byId = new Map(hits.map((hit) => [hit.id, hit]))
  const rowOf = (id: string, title: string): DocumentRow => {
    const hit = byId.get(id)
    const passage = hit?.inText ? hit.passage : ''
    const at = wordIn(passage, query)
    return {
      id,
      title,
      product: hit?.product ?? '',
      passage: fromWord(withoutHeading(passage, title), query),
      ...(at === undefined ? {} : { at }),
    }
  }
  const leading = artifacts
    .filter((artifact) => textScore(artifact.title, query) === 300)
    .map((artifact) => rowOf(artifact.id, artifact.title))
  const led = new Set(leading.map((row) => row.id))
  const found = hits
    .filter((hit) => !led.has(hit.id) && (hit.inText || hit.comment?.author !== 'owner'))
    .map((hit) => {
      const row = rowOf(hit.id, hit.title)
      return hit.inText ? row : { ...row, passage: fromWord(hit.passage, query) }
    })
  const placed = new Set([...led, ...found.map((row) => row.id)])
  // the text search takes whole words only: a title that holds a word still being typed comes after its answers
  // the whole id finds its document; a part of one would match every document ("art")
  const titled = rank(artifacts, (artifact) => (artifact.id === query.trim() ? 300 : textScore(artifact.title, query)))
    .filter((artifact) => !placed.has(artifact.id))
    .map((artifact) => rowOf(artifact.id, artifact.title))
  return [...leading, ...found, ...titled].slice(0, MAX_DOCUMENTS)
}

/** His comments the words are in, each a row of its own, in the text search's order. */
export function commentRows(query: string, hits: readonly SearchHit[]): CommentRow[] {
  return hits
    .flatMap((hit): CommentRow[] => {
      const comment = hit.comment
      if (comment?.author !== 'owner') return []
      return [
        {
          id: comment.id,
          document: hit.id,
          documentTitle: hit.title,
          comment: fromWord(comment.comment, query),
          madeAt: comment.at,
          // a comment on the whole document or on a picture has no passage to open at
          ...(comment.quote === '' || comment.path === GLOBAL_PATH || /^Image \d+($|:| ·)/.test(comment.quote)
            ? {}
            : { at: comment.quote.slice(0, 500) }),
        },
      ]
    })
    .slice(0, MAX_COMMENTS)
}

/** A row's title: cut to the word only when the line under it does not show the word either. */
export function titleFor(title: string, detail: string, query: string): string {
  return wordStart(detail, query) === -1 ? fromWord(title, query) : title
}

/** How many documents he had open the empty palette offers. */
const MAX_OPEN_AGAIN = 4

/** A document he had open, as "Open again" lists it. */
export interface OpenedDocument {
  id: string
  title: string
  sentence: string
  /** its plan's name, else its product; empty when it has neither */
  where: string
}

/** The documents he had open last, the newest first, without the one he is looking at: Enter brings back the one before. */
export function openAgain(
  library: Pick<LibraryModel, 'again' | 'current'> | undefined,
  view: PaletteView | null,
): OpenedDocument[] {
  if (!library) return []
  const planOf = new Map(
    library.current.flatMap((group) => group.documents.map((document) => [document.id, group.name] as const)),
  )
  return library.again
    .filter((document) => !(view?.type === 'artifact' && view.id === document.id))
    .slice(0, MAX_OPEN_AGAIN)
    .map((document) => ({
      id: document.id,
      title: document.title,
      sentence: document.sentence,
      where: planOf.get(document.id) ?? document.product ?? '',
    }))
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
  if (peek && peek.kind !== 'need' && peek.kind !== 'plan') return { type: peek.kind, id: peek.id }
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
  /** the Needs you item that waits on this Issue */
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
      ...(facts.needItem ? [{ id: 'context-answer', title: `Answer Issue ${n}`, keywords: 'needs you reply' }] : []),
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
