import type { ArtifactList, CollectionList, EndeavoursModel } from '@software-factory/contract'
import { type ArtifactFilters, type ArtifactRow, type CollectionEntry, type Hidden, visibleRows } from './artifacts.ts'

type Changes = NonNullable<ArtifactList['artifacts'][number]['changedSinceSeen']>
export type Endeavour = EndeavoursModel['endeavours'][number]
type Collection = CollectionList['collections'][number]

/** An unmarked item counts as new only this long: older ones the owner never opened are in All, not in Changed. */
const NEW_FOR_MS = 7 * 24 * 60 * 60 * 1000

/** One thing the list opens: an artifact or a collection of pages. */
export type Subject =
  | { kind: 'artifact'; key: string; id: string; row: ArtifactRow }
  | { kind: 'collection'; key: string; id: string; entry: CollectionEntry }

const artifactKey = (id: string): string => `a:${id}`
export const collectionKey = (id: string): string => `c:${id}`

export interface Changed {
  subject: Subject
  /** the change in words: the first one, and how many more */
  words: string
  /** when it changed, for the order; the filing time of a new one */
  at: number
  isNew: boolean
}

const wordsOf = (changes: Changes['changes']): string => {
  const [first, ...rest] = changes
  if (!first) return ''
  return rest.length > 0 ? `${first.text} (+${rest.length} more)` : first.text
}

const latest = (times: readonly (string | null)[], fallback: number): number =>
  Math.max(...times.flatMap((t) => (t ? [Date.parse(t)] : [])), fallback)

/** What a subject changed since the owner last looked, or null when nothing did (or it is old and never opened). */
function changedOf(subject: Subject, seen: Changes | null | undefined, filedAt: number, now: number): Changed | null {
  if (!seen || seen.changes.length === 0) return null
  if (seen.seenAt === null) {
    if (now - filedAt > NEW_FOR_MS) return null
    return { subject, words: 'New', at: filedAt, isNew: true }
  }
  return {
    subject,
    words: wordsOf(seen.changes),
    at: latest(
      seen.changes.map((c) => c.at),
      Date.parse(seen.seenAt),
    ),
    isNew: false,
  }
}

const artifactSubject = (row: ArtifactRow): Subject => ({
  kind: 'artifact',
  key: artifactKey(row.artifact.id),
  id: row.artifact.id,
  row,
})
const collectionSubject = (entry: CollectionEntry): Subject => ({
  kind: 'collection',
  key: collectionKey(entry.collection.id),
  id: entry.collection.id,
  entry,
})

const collectionFiled = (collection: Collection): number => Date.parse(collection.lastChange ?? collection.createdAt)

const collectionShown = (entry: CollectionEntry, filters: ArtifactFilters): boolean =>
  (!filters.project || entry.collection.repo === filters.project) &&
  (!filters.kind || entry.members.some((row) => row.artifact.kind === filters.kind))

/**
 * What changed since the owner looked, newest change first: loose artifacts and collections (a collection stands for its
 * pages). A row the default view hides (a finished Spec, a replaced copy) is no news.
 */
export function changedItems(
  rows: readonly ArtifactRow[],
  collections: readonly CollectionEntry[],
  hidden: ReadonlyMap<string, Hidden>,
  filters: ArtifactFilters,
  now: number,
): Changed[] {
  const grouped = new Set(collections.flatMap((entry) => entry.collection.members))
  const found: (Changed | null)[] = [
    ...collections
      .filter((entry) => collectionShown(entry, filters))
      .map((entry) =>
        changedOf(collectionSubject(entry), entry.collection.changedSinceSeen, collectionFiled(entry.collection), now),
      ),
    ...visibleRows(rows, filters)
      // a Decision waits for an answer, which is Needs you's, and it takes no read mark
      .filter(
        (row) => !grouped.has(row.artifact.id) && !hidden.has(row.artifact.id) && row.artifact.kind !== 'decision',
      )
      .map((row) =>
        changedOf(artifactSubject(row), row.artifact.changedSinceSeen, Date.parse(row.artifact.createdAt), now),
      ),
  ]
  return found.flatMap((item) => (item ? [item] : [])).sort((a, b) => b.at - a.at)
}

/** The pinned collections that pass the filters, in the server's order (latest pin first). */
export const shelves = (collections: readonly CollectionEntry[], filters: ArtifactFilters): CollectionEntry[] =>
  collections.filter((entry) => entry.collection.pinnedAt && collectionShown(entry, filters))

export interface Dated {
  subject: Subject
  at: number
  /** why Show all brought it back */
  hidden: Hidden | null
}

/**
 * Everything that is no pinned shelf, newest first: unpinned collections stand for their pages, every other artifact for
 * itself. `rows` are already the ones the page lists (the default view or Show all).
 */
export function datedItems(
  rows: readonly ArtifactRow[],
  collections: readonly CollectionEntry[],
  hidden: ReadonlyMap<string, Hidden>,
  filters: ArtifactFilters,
): Dated[] {
  const grouped = new Set(collections.flatMap((entry) => entry.collection.members))
  return [
    ...collections
      .filter((entry) => !entry.collection.pinnedAt && collectionShown(entry, filters))
      .map((entry) => ({ subject: collectionSubject(entry), at: collectionFiled(entry.collection), hidden: null })),
    ...visibleRows(rows, filters)
      .filter((row) => !grouped.has(row.artifact.id))
      .map((row) => ({
        subject: artifactSubject(row),
        at: Date.parse(row.artifact.createdAt),
        hidden: hidden.get(row.artifact.id) ?? null,
      })),
  ].sort((a, b) => b.at - a.at)
}

const DAY = 24 * 60 * 60 * 1000

export const PERIODS = ['This week', 'Last week', 'Earlier'] as const
export type Period = (typeof PERIODS)[number]

/** The period of a time against Monday 00:00 of the reader's week. */
export function periodOf(at: number, now: number): Period {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const monday = today.getTime() - ((today.getDay() + 6) % 7) * DAY
  if (at >= monday) return 'This week'
  return at >= monday - 7 * DAY ? 'Last week' : 'Earlier'
}

/** The endeavours that pass the project filter. */
export const endeavoursOf = (endeavours: readonly Endeavour[], project?: string): Endeavour[] =>
  endeavours.filter((endeavour) => !project || endeavour.repo === project)

/** What an endeavour's figures say in one line. */
export function figureWords({ figures }: Endeavour): string {
  return [
    figures.shipped > 0 ? `${figures.shipped} shipped since you looked` : null,
    // a plan counts rows, filable ones included, so the figure names no unit (as the Pulse's does)
    `${figures.open} open`,
    figures.waiting > 0 ? `${figures.waiting} on hold` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Whether a subject passes the page's kind and project filters. */
export const subjectShown = (subject: Subject, filters: ArtifactFilters): boolean =>
  subject.kind === 'collection'
    ? collectionShown(subject.entry, filters)
    : visibleRows([subject.row], filters).length > 0

/** The item the pane shows before one is chosen: the first the list draws, top to bottom. */
export function firstKey(
  changed: readonly Changed[],
  endeavours: readonly Endeavour[],
  pinned: readonly CollectionEntry[],
  dated: readonly Dated[],
): Subject['key'] | undefined {
  const endeavour = endeavours.find((e) => e.kind === 'collection')
  return (
    changed[0]?.subject.key ??
    (endeavour ? collectionKey(endeavour.id.replace(/^collection:/, '')) : undefined) ??
    (pinned[0] ? collectionKey(pinned[0].collection.id) : undefined) ??
    dated[0]?.subject.key
  )
}

/** The item an address names, as a list key; null for any other address. */
export function keyOfPath(pathname: string): Subject['key'] | null {
  const [, root, second, third] = pathname.split('/')
  if (root !== 'artifacts' || !second) return null
  if (second === 'collections') return third ? collectionKey(decodeURIComponent(third)) : null
  return artifactKey(decodeURIComponent(second))
}

/** A key back to what it opens. */
export function idOfKey(key: string): { kind: Subject['kind']; id: string } {
  return key.startsWith('c:') ? { kind: 'collection', id: key.slice(2) } : { kind: 'artifact', id: key.slice(2) }
}
