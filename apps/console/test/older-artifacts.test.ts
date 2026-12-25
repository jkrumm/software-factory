import { describe, expect, test } from 'bun:test'
import type { ArtifactList, CollectionList } from '@software-factory/contract'
import {
  ARTIFACT_PAGE,
  artifactsAfter,
  cursorAfter,
  entriesOf,
  hiddenRows,
  rowsOf,
  withOlder,
} from '../src/lib/artifacts.ts'
import { readingRows, searched } from '../src/lib/reading-list.ts'

type Artifact = ArtifactList['artifacts'][number]

const report = (id: string, title: string, minute: number): Artifact => ({
  id,
  issueId: null,
  repo: 'argo',
  links: [],
  commentsBy: null,
  retiredAt: null,
  collectionId: null,
  issueClosed: null,
  issueRepo: null,
  changedSinceSeen: null,
  kind: 'report',
  title,
  format: 'html',
  author: 'factory',
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
  revisionCount: 0,
  latestRevisionAt: null,
  openComments: 0,
  readAt: null,
  openedAt: null,
  readRevision: null,
  forOwner: true,
  writer: null,
  plans: [],
  product: null,
  revisions: [],
})

// newest first, as the API answers: 1,100 newer Reports and then the one looked for
const all = [
  ...Array.from({ length: 1100 }, (_, n) => report(`a${n}`, `Newer ${n}`, 2000 - n)),
  report('oldest', 'The first pin report', 0),
]
const pageAfter = async (before: string) => {
  const from = all.findIndex((artifact) => artifact.id === before) + 1
  return all.slice(from, from + ARTIFACT_PAGE)
}

const pinned: CollectionList['collections'][number] = {
  id: 'shelf',
  title: 'Pinned',
  repo: 'argo',
  lead: null,
  pinnedAt: '2026-01-02T00:00:00.000Z',
  createdAt: '2026-01-02T00:00:00.000Z',
  members: ['oldest'],
  memberCount: 1,
  lastChange: null,
  openComments: 0,
  revisionCount: 0,
  latestRevisionAt: null,
  readAt: null,
  forOwner: true,
  changedSinceSeen: { seenAt: null, changes: [] },
}

describe('artifacts older than the newest page', () => {
  test('a Report behind 1,100 newer ones is found by its title and its pinned collection shows it', async () => {
    const newest = all.slice(0, ARTIFACT_PAGE)
    const cursor = cursorAfter(newest)
    if (cursor === null) throw new Error('a full page has a next one')

    const artifacts = withOlder(newest, await artifactsAfter(cursor, pageAfter))
    expect(artifacts).toHaveLength(all.length)

    const rows = rowsOf(artifacts, [])
    const entries = entriesOf([pinned], rows)
    expect(entries[0]?.members.map((row) => row.artifact.id)).toEqual(['oldest'])

    const table = readingRows(rows, [], hiddenRows(rows), {})
    expect(searched(table, 'first pin').map((row) => row.id)).toEqual(['oldest'])
  })

  test('a page that is not full is the last one, and an artifact read twice is listed once', () => {
    expect(cursorAfter(all.slice(0, 3))).toBeNull()
    expect(withOlder(all.slice(0, 2), all.slice(1, 3)).map((artifact) => artifact.id)).toEqual(['a0', 'a1', 'a2'])
  })
})
