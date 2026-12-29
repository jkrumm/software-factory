import { type TabKey, tabOf } from '@/lib/issue-page'

/**
 * The peek: an Issue, an artifact or one item that waits on the owner, opened in a right-side panel over whatever page the owner is on. It lives in the
 * URL (`?peek=issues/12`, `?peek=artifacts/<id>`, with `peekTab` for the Issue's tab and `peekRevision` for the
 * artifact's revision), so a reload and the browser's back button restore it.
 */
export type Peek =
  | { kind: 'issue'; id: string; tab?: TabKey; beside?: true }
  | { kind: 'artifact'; id: string; revision?: number }
  | { kind: 'need'; id: string }
  /** the open plan rows of a product, `id` the projects that hold its plan, comma-joined */
  | { kind: 'plan'; id: string }

export type PeekSearch = Partial<{ peek: string; peekTab: string; peekRevision: number; peekBeside: string }>

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

const positive = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** What a URL's search says is peeked at; null for none or for a value that names nothing we can show. */
export function peekOf(search: Record<string, unknown>): Peek | null {
  const value = text(search.peek)
  if (!value) return null
  const [collection, ...rest] = value.split('/')
  const id = rest.join('/')
  if (!id) return null
  if (collection === 'issues' && /^\d+$/.test(id)) {
    const tab = tabOf(search.peekTab)
    return {
      kind: 'issue',
      id,
      ...(tab ? { tab } : {}),
      ...(search.peekBeside === 'yes' ? { beside: true as const } : {}),
    }
  }
  if (collection === 'artifacts') {
    const revision = positive(search.peekRevision)
    return { kind: 'artifact', id, ...(revision ? { revision } : {}) }
  }
  if (collection === 'needs') return { kind: 'need', id }
  if (collection === 'plans') return { kind: 'plan', id }
  return null
}

/** The search keys of a peek; every key not used is `undefined`, so spreading it over a search clears the old peek. */
export function peekSearch(peek: Peek | null): PeekSearch {
  const none = { peek: undefined, peekTab: undefined, peekRevision: undefined, peekBeside: undefined }
  if (!peek) return none
  if (peek.kind === 'issue')
    return { ...none, peek: `issues/${peek.id}`, peekTab: peek.tab, peekBeside: peek.beside ? 'yes' : undefined }
  if (peek.kind === 'need') return { ...none, peek: `needs/${peek.id}` }
  if (peek.kind === 'plan') return { ...none, peek: `plans/${peek.id}` }
  return { ...none, peek: `artifacts/${peek.id}`, peekRevision: peek.revision }
}

let opened: readonly string[] = []

/** The list the panel was opened from, held outside React: the panel remounts as it moves beside a chat. */
export const peekList = (): readonly string[] => opened
export const setPeekList = (next: readonly string[]): void => {
  opened = next
}

type Opener = (peek: Peek, from?: Element) => void

let opener: Opener | null = null

/** The mounted `PeekHost` registers how it opens a peek. */
export const setPeekOpener = (next: Opener | null): void => {
  opener = next
}

/** Opens a peek from what is not a link (a Chain node is a button), with the history step a click on a link takes. */
export const openPeek = (peek: Peek, from?: Element): void => opener?.(peek, from)

/** The change a link or a Chain node stands for, by its number; null for anything else. */
function changeOf(el: Element): string | null {
  const href = el.getAttribute('href') ?? ''
  const link = /^\/issues\/(\d+)(?:[?#]|$)/.exec(href)?.[1]
  return link ?? /^issue_(\d+)$/.exec(el.getAttribute('data-id') ?? '')?.[1] ?? null
}

const LISTS = 'table, ul, ol, [role="list"], [role="toolbar"], [role="grid"], [data-slot="chain-view"]'
const CHANGES = 'a[href^="/issues/"], [data-id^="issue_"]'

const changesIn = (root: Element): string[] => [
  ...new Set([...root.querySelectorAll(CHANGES)].flatMap((el) => changeOf(el) ?? [])),
]

/**
 * The changes the panel steps through, in the order drawn: those of the list the click was in, else of the whole page
 * where that list holds only one.
 */
export function listAround(from: Element): string[] {
  const near = from.closest(LISTS)
  const found = near ? changesIn(near) : []
  if (found.length > 1) return found
  const page = from.closest('main') ?? document.querySelector('main')
  return page ? changesIn(page) : found
}

/** The peek a link to this page stands for: `/issues/12` and `/artifacts/<id>`; every other address, and a view of the page that has no peek form (a comparison), is null. */
export function peekTarget(pathname: string, params: URLSearchParams): Peek | null {
  const [, collection, rawId, ...rest] = pathname.replace(/\/+$/, '').split('/')
  if (!rawId || rest.length > 0) return null
  const id = decodeURIComponent(rawId)
  if (collection === 'issues') return peekOf({ peek: `issues/${id}`, peekTab: params.get('tab') ?? undefined })
  if (collection === 'artifacts') {
    if (params.has('compare')) return null
    return peekOf({ peek: `artifacts/${id}`, peekRevision: params.get('revision') ?? undefined })
  }
  return null
}

/** The page of a peek, for "Open full page". */
export function peekPage(peek: Peek): {
  to: '/issues/$id' | '/artifacts/$id' | '/needs-you' | '/work'
  params: { id: string }
  search: object
} {
  if (peek.kind === 'need') return { to: '/needs-you', params: { id: peek.id }, search: { item: peek.id } }
  if (peek.kind === 'plan') return { to: '/work', params: { id: peek.id }, search: { project: peek.id } }
  if (peek.kind === 'issue')
    return { to: '/issues/$id', params: { id: peek.id }, search: peek.tab ? { tab: peek.tab } : {} }
  return { to: '/artifacts/$id', params: { id: peek.id }, search: peek.revision ? { revision: peek.revision } : {} }
}

export interface ClickLike {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  defaultPrevented: boolean
}

/** A plain primary click: the one that opens the peek. Any modifier is the browser's own (a new tab) or the full page. */
export const isPlainClick = (event: ClickLike): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.defaultPrevented
