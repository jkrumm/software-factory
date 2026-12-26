/**
 * The documents open as tabs in the Console's reader: which, in what order, which are pinned (kept per browser), and where
 * the owner was in each document he read (kept per browser, the last ones). Only the factory's own documents are tabs: another site refuses to be
 * framed, so its link opens in the browser as before.
 */
import { persisted } from 'basalt-ui'
import { z } from 'zod'

export interface OpenDocument {
  id: string
  title: string
  pinned: boolean
}

/** Past this many the oldest unpinned tab gives way. */
export const TAB_LIMIT = 10

export const openDocuments = persisted<OpenDocument[]>('console-open-documents', {
  version: 1,
  initial: [],
  schema: z.array(z.object({ id: z.string(), title: z.string(), pinned: z.boolean() })),
})

/** `id` as a tab: a new one goes to the end, an open one keeps its place and takes the title. */
export function withTab(tabs: readonly OpenDocument[], id: string, title: string): OpenDocument[] {
  if (tabs.some((tab) => tab.id === id)) return tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab))
  const next = [...tabs, { id, title, pinned: false }]
  const gone = next.length > TAB_LIMIT ? next.find((tab) => !tab.pinned && tab.id !== id) : undefined
  return next.filter((tab) => tab !== gone)
}

export const withoutTab = (tabs: readonly OpenDocument[], id: string): OpenDocument[] =>
  tabs.filter((tab) => tab.id !== id)

/** The tab to show once `id` closes: the one after it, else the one before. */
export function neighbourOf(tabs: readonly OpenDocument[], id: string): string | null {
  const at = tabs.findIndex((tab) => tab.id === id)
  return at === -1 ? null : ((tabs[at + 1] ?? tabs[at - 1])?.id ?? null)
}

export function movedTab(tabs: readonly OpenDocument[], from: number, to: number): OpenDocument[] {
  const next = [...tabs]
  const [tab] = next.splice(from, 1)
  if (tab) next.splice(to, 0, tab)
  return next
}

/** Pinned tabs lead the strip, each side in the order it had. */
export function pinnedTab(tabs: readonly OpenDocument[], id: string, pinned: boolean): OpenDocument[] {
  const next = tabs.map((tab) => (tab.id === id ? { ...tab, pinned } : tab))
  return [...next.filter((tab) => tab.pinned), ...next.filter((tab) => !tab.pinned)]
}

export const keptOnly = (tabs: readonly OpenDocument[], id: string): OpenDocument[] =>
  tabs.filter((tab) => tab.pinned || tab.id === id)

/** Past this many documents the one read longest ago is read from its top again. */
export const PLACE_LIMIT = 300

/** Oldest written first, so the one to drop is in front. */
const places = persisted<[key: string, top: number][]>('console-reading-places', {
  version: 1,
  initial: [],
  schema: z.array(z.tuple([z.string(), z.number()])),
})

/** The key of a place: one per document and revision, as another revision is another text. */
export const placeKey = (id: string, revision: number): string => `${id}@${revision}`

export const placeOf = (key: string): number => places.get().find(([kept]) => kept === key)?.[1] ?? 0

export function keepPlace(key: string, top: number): void {
  const rest = places.get().filter(([kept]) => kept !== key)
  places.set([...rest, [key, top] as [string, number]].slice(-PLACE_LIMIT))
}
