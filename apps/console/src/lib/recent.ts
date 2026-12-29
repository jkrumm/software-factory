import { useRouterState } from '@tanstack/react-router'
import { persisted } from 'basalt-ui'
import { useEffect } from 'react'
import { adoptStored } from './adopt-stored.ts'
import { pageViewOf, viewOf, type PaletteView } from './palette.ts'
import { thingAt } from './thing.ts'

const RECENT_TYPES = ['issue', 'artifact', 'collection', 'project', 'product', 'chat'] as const
export type RecentType = (typeof RECENT_TYPES)[number]
export interface RecentEntry {
  type: RecentType
  id: string
  /** epoch ms of the visit */
  at: number
}

const LIMIT = 8

const isEntry = (value: unknown): value is RecentEntry => {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    (RECENT_TYPES as readonly unknown[]).includes(entry.type) &&
    typeof entry.id === 'string' &&
    typeof entry.at === 'number'
  )
}

/** Read entry by entry: one the shape no longer fits is dropped, the rest kept. */
const recent = persisted<unknown[]>('console-recent', { version: 1, initial: [] })
adoptStored(recent, 'console-recent', (raw) => {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
})

/** The last visited things, newest first; empty when storage is missing or holds something else. */
export function readRecent(): RecentEntry[] {
  const stored = recent.get()
  return Array.isArray(stored) ? stored.filter(isEntry).slice(0, LIMIT) : []
}

/** Puts a visit first, replacing an earlier visit of the same thing; keeps the last eight. A full or blocked storage keeps them for this page. */
function recordVisit(entry: RecentEntry): void {
  const rest = readRecent().filter((old) => old.type !== entry.type || old.id !== entry.id)
  recent.set([entry, ...rest].slice(0, LIMIT))
}

/** The Issue or project the page before the chats showed; null when the last page showed neither. */
let cameFrom: PaletteView | null = null
export const readCameFrom = (): PaletteView | null => cameFrom

/** Records the Issue, artifact, collection, project, product or chat a page or its peek shows, as the address changes. Call it once, in the shell. */
export function useRecordVisits(): void {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const peekKey = useRouterState({
    select: (s) => {
      const peek = (s.location.search as Record<string, unknown>).peek
      return typeof peek === 'string' ? peek : ''
    },
  })
  useEffect(() => {
    const at = Date.now()
    const page = pageViewOf(pathname)
    const peeked = peekKey ? viewOf('/', { peek: peekKey }) : null
    // the chats keep what the page before them showed
    if (!pathname.startsWith('/chats'))
      cameFrom = [peeked, page].find((view) => view?.type === 'issue' || view?.type === 'project') ?? null
    // the page first, so the peeked thing, which is on top, ends up newest
    for (const view of [page, peeked]) {
      if (!view) continue
      recordVisit({ type: view.type, id: view.type === 'project' ? view.name : view.id, at })
    }
    const thing = thingAt(pathname)
    if (thing?.kind === 'chat') recordVisit({ type: 'chat', id: String(thing.thread), at })
    if (thing?.kind === 'product') recordVisit({ type: 'product', id: thing.slug, at })
  }, [pathname, peekKey])
}
