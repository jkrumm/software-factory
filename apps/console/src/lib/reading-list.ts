import type { ArtifactList } from '@software-factory/contract'
import { ageWords } from './age.ts'
import { type ArtifactFilters, type ArtifactRow, type CollectionEntry, type Hidden, visibleRows } from './artifacts.ts'
import { ARTIFACT_KIND_LABEL } from './needs.ts'

type Artifact = ArtifactList['artifacts'][number]

/** The two tabs: what is addressed to the owner, and what the agents filed besides. */
export const READING_TABS = ['for-you', 'agent'] as const
export type ReadingTab = (typeof READING_TABS)[number]

/** The kind column's values: an artifact's kind, or a collection of pages. */
export type ReadingKind = Artifact['kind'] | 'collection'

/** One line of the Reading table: an artifact or a collection of pages, with what the owner needs to triage it. */
export interface ReadingRow {
  /** `a:<id>` or `c:<id>`: the key a path names (`keyOfPath`) */
  key: string
  id: string
  kind: 'artifact' | 'collection'
  title: string
  /** the project; empty when none is known */
  project: string
  type: ReadingKind
  /** "Report", "Collection" */
  typeWords: string
  /** pages of a collection; null for an artifact */
  pages: number | null
  /** who filed it, in words; empty for a collection */
  author: string
  forOwner: boolean
  /** something changed since the owner looked, or he never did: the server's `changedSinceSeen` says both */
  unread: boolean
  /** why Show all brought it back; null for a row the default view keeps */
  hidden: Hidden | null
  /** the newest change (filing, revision, comment, verdict), epoch ms */
  changedAt: number
  /** revisions of the artifact, or of all pages of a collection; 0 for none */
  revisions: number
  /** a revision exists that the owner's last look did not include */
  revisionUnread: boolean
  readAt: number | null
  readRevision: number | null
  openComments: number
  pinned: boolean
}

const artifactKey = (id: string): string => `a:${id}`
const collectionKey = (id: string): string => `c:${id}`

const time = (iso: string | null): number | null => (iso ? Date.parse(iso) : null)

const AUTHOR_WORDS: Record<Artifact['author'], string> = { lead: 'Lead', factory: 'Factory' }

const collectionShown = (entry: CollectionEntry, filters: ArtifactFilters): boolean =>
  (!filters.project || entry.collection.repo === filters.project) &&
  (!filters.kind || entry.members.some((row) => row.artifact.kind === filters.kind))

/** The newest of an artifact's own times: filed, last revision, and the changes the owner has not seen. */
function changedAtOf(artifact: Artifact): number {
  const times = [
    Date.parse(artifact.createdAt),
    time(artifact.latestRevisionAt),
    ...(artifact.changedSinceSeen?.changes.map((change) => time(change.at)) ?? []),
  ]
  return Math.max(...times.flatMap((t) => (t === null ? [] : [t])))
}

function artifactRow(row: ArtifactRow, hidden: Hidden | null): ReadingRow {
  const { artifact } = row
  const readRevision = artifact.readRevision
  return {
    key: artifactKey(artifact.id),
    id: artifact.id,
    kind: 'artifact',
    title: artifact.title,
    project: row.project ?? '',
    type: artifact.kind,
    typeWords: ARTIFACT_KIND_LABEL[artifact.kind] ?? artifact.kind,
    pages: null,
    author: AUTHOR_WORDS[artifact.author],
    forOwner: artifact.forOwner,
    unread: artifact.changedSinceSeen ? artifact.changedSinceSeen.changes.length > 0 : artifact.readAt === null,
    hidden,
    changedAt: changedAtOf(artifact),
    revisions: artifact.revisionCount,
    revisionUnread: readRevision !== null && readRevision < artifact.revisionCount,
    readAt: time(artifact.readAt),
    readRevision,
    openComments: artifact.openComments,
    pinned: false,
  }
}

function collectionRow(entry: CollectionEntry): ReadingRow {
  const { collection } = entry
  return {
    key: collectionKey(collection.id),
    id: collection.id,
    kind: 'collection',
    title: collection.title,
    project: collection.repo,
    type: 'collection',
    typeWords: 'Collection',
    pages: collection.memberCount,
    author: '',
    forOwner: collection.forOwner,
    unread: collection.changedSinceSeen.changes.length > 0,
    hidden: null,
    changedAt: Date.parse(collection.lastChange ?? collection.createdAt),
    revisions: collection.revisionCount,
    revisionUnread: false,
    readAt: time(collection.readAt),
    readRevision: null,
    openComments: collection.openComments,
    pinned: collection.pinnedAt !== null,
  }
}

/**
 * Every line of the table, pinned collections first and then the newest change first: loose artifacts and collections
 * (a collection stands for its pages) that pass the kind and project filters. `rows` are the ones the page lists (the
 * default view or Show all); lead evidence belongs to the Agent output tab, so it stays in whichever view.
 */
export function readingRows(
  rows: readonly ArtifactRow[],
  collections: readonly CollectionEntry[],
  hidden: ReadonlyMap<string, Hidden>,
  filters: ArtifactFilters,
): ReadingRow[] {
  const grouped = new Set(collections.flatMap((entry) => entry.collection.members))
  return [
    ...collections.filter((entry) => collectionShown(entry, filters)).map(collectionRow),
    ...visibleRows(rows, filters)
      .filter((row) => !grouped.has(row.artifact.id))
      .map((row) => artifactRow(row, hidden.get(row.artifact.id) ?? null)),
  ].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.changedAt - a.changedAt)
}

/**
 * The rows the page lists: every one with Show all, else those the default view keeps. Lead evidence is the agents' output
 * and has a tab of its own, so the default view keeps it; a replaced copy and a closed Issue's Spec stay behind Show all.
 */
export const readingListed = (
  rows: readonly ArtifactRow[],
  hidden: ReadonlyMap<string, Hidden>,
  all: boolean,
): ArtifactRow[] =>
  all
    ? [...rows]
    : rows.filter((row) => {
        const why = hidden.get(row.artifact.id)
        return why === undefined || why === 'evidence'
      })

/** What is new to him: the For you rows he has not read since they changed. Reading marks the same rows unread. */
export const toReadRows = (rows: readonly ReadingRow[]): ReadingRow[] =>
  rows.filter((row) => row.forOwner && row.unread)

/** The rows of a tab. */
export const rowsOfTab = (rows: readonly ReadingRow[], tab: ReadingTab): ReadingRow[] =>
  rows.filter((row) => row.forOwner === (tab === 'for-you'))

/** The rows whose title holds every word of the search, in any case. */
export function searched(rows: readonly ReadingRow[], q: string): ReadingRow[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length === 0 ? [...rows] : rows.filter((row) => words.every((w) => row.title.toLowerCase().includes(w)))
}

/** What the owner's last look was: "Never", or when and which revision. */
export function readWords(row: ReadingRow, now: number): string {
  if (row.readAt === null) return 'Never'
  const when = ageWords(Math.max(0, now - row.readAt))
  return row.readRevision === null ? when : `${when} · Rev ${row.readRevision}`
}

/** One thing the list opens, as its address names it. */
export interface Subject {
  kind: 'artifact' | 'collection'
  id: string
}

/** The item an address names, as a list key; null for any other address. */
export function keyOfPath(pathname: string): string | null {
  const [, root, second, third] = pathname.split('/')
  if (root !== 'artifacts' || !second) return null
  if (second === 'collections') return third ? collectionKey(decodeURIComponent(third)) : null
  return artifactKey(decodeURIComponent(second))
}

/** A key back to what it opens. */
export function idOfKey(key: string): Subject {
  return key.startsWith('c:') ? { kind: 'collection', id: key.slice(2) } : { kind: 'artifact', id: key.slice(2) }
}
