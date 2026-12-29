import { describe, expect, test } from 'bun:test'
import type { ArtifactList } from '@software-factory/contract'
import { type Collection, entriesOf, hiddenRows, rowsOf } from '../src/lib/artifacts.ts'
import {
  idOfKey,
  keyOfPath,
  readingListed,
  readingRows,
  readWords,
  rowsOfTab,
  searched,
} from '../src/lib/reading-list.ts'

type Artifact = ArtifactList['artifacts'][number]
type Seen = NonNullable<Artifact['changedSinceSeen']>

const NOW = Date.parse('2026-12-04T12:00:00.000Z')
const fresh = '2026-12-03T12:00:00.000Z'
const old = '2026-10-01T12:00:00.000Z'

const never: Seen = { seenAt: null, changes: [{ kind: 'new', text: 'Not opened yet', at: null }] }
const quiet: Seen = { seenAt: fresh, changes: [] }
const revised: Seen = {
  seenAt: old,
  changes: [
    { kind: 'revised', text: 'Revision 2: 4507 shipped', at: fresh },
    { kind: 'reply', text: 'Reply to your comment', at: old },
  ],
}

const artifact = (
  id: string,
  createdAt: string,
  seen: Seen,
  repo = 'argo',
  extra: Partial<Artifact> = {},
): Artifact => ({
  id,
  issueId: null,
  repo,
  links: [],
  commentsBy: null,
  retiredAt: null,
  collectionId: null,
  issueClosed: null,
  issueRepo: null,
  changedSinceSeen: seen,
  kind: 'report',
  title: `Title ${id}`,
  format: 'html',
  author: 'lead',
  createdAt,
  revisionCount: 0,
  latestRevisionAt: null,
  openComments: 0,
  readAt: null,
  openedAt: null,
  readRevision: null,
  forOwner: false,
  writer: null,
  plans: [],
  product: null,
  revisions: [],
  ...extra,
})

const collection = (id: string, pinnedAt: string | null, members: string[], seen: Seen): Collection => ({
  id,
  title: `Collection ${id}`,
  repo: 'argo',
  lead: null,
  pinnedAt,
  createdAt: old,
  members,
  memberCount: members.length,
  lastChange: fresh,
  openComments: 0,
  revisionCount: 0,
  latestRevisionAt: null,
  readAt: null,
  forOwner: false,
  changedSinceSeen: seen,
})

const rows = rowsOf(
  [
    artifact('new', fresh, never),
    artifact('old-unread', old, never),
    artifact('quiet', fresh, quiet),
    artifact('revised', old, revised),
    artifact('member', fresh, never),
  ],
  [],
)
const entries = entriesOf([collection('shelf', fresh, ['member'], revised), collection('loose', null, [], quiet)], rows)
const hidden = hiddenRows(rows)

describe('readingRows', () => {
  const items = readingRows(rows, entries, hidden, {})
  const row = (key: string) => items.find((item) => item.key === key)

  test('one line per loose artifact and per collection; a collection stands for its pages', () => {
    expect(items.map((item) => item.key).sort()).toEqual([
      'a:new',
      'a:old-unread',
      'a:quiet',
      'a:revised',
      'c:loose',
      'c:shelf',
    ])
  })

  test('the pinned collection leads, then the newest change first', () => {
    expect(items[0]?.key).toBe('c:shelf')
    expect(items.slice(1).map((item) => item.changedAt)).toEqual(
      items
        .slice(1)
        .map((item) => item.changedAt)
        .sort((a, b) => b - a),
    )
  })

  test('unread is what the server says changed, or an item never looked at', () => {
    expect(row('a:new')?.unread).toBe(true)
    expect(row('a:old-unread')?.unread).toBe(true)
    expect(row('a:revised')?.unread).toBe(true)
    expect(row('a:quiet')).toMatchObject({ unread: false })
  })

  test('the change time is the newest of filing, revision and the changes not seen', () => {
    expect(row('a:revised')?.changedAt).toBe(Date.parse(fresh))
    expect(row('a:quiet')?.changedAt).toBe(Date.parse(fresh))
    expect(row('c:shelf')).toMatchObject({ pinned: true, pages: 1, type: 'collection' })
  })

  test('a revision the last look did not include is marked', () => {
    const revisions = readingRows(
      rowsOf(
        [
          artifact('seen', fresh, quiet, 'argo', { revisionCount: 3, readRevision: 3, readAt: fresh }),
          artifact('behind', fresh, revised, 'argo', { revisionCount: 3, readRevision: 2, readAt: fresh }),
          artifact('unopened', fresh, never, 'argo', { revisionCount: 1 }),
        ],
        [],
      ),
      [],
      new Map(),
      {},
    )
    const by = (key: string) => revisions.find((item) => item.key === key)
    expect(by('a:seen')).toMatchObject({ revisions: 3, revisionUnread: false })
    expect(by('a:behind')).toMatchObject({ revisions: 3, revisionUnread: true })
    expect(by('a:unopened')).toMatchObject({ revisionUnread: false, readRevision: null })
  })

  test('follows the filters', () => {
    expect(readingRows(rows, entries, hidden, { project: 'other' })).toEqual([])
  })
})

describe('tabs, search and the default view', () => {
  const mixed = rowsOf(
    [
      artifact('mine', fresh, never, 'argo', { forOwner: true, title: 'Retention notes' }),
      artifact('theirs', fresh, never, 'argo', { title: 'Lead evidence for 4507', issueId: 'issue_1' }),
      artifact('copy', old, never, 'argo', { title: 'Retention notes' }),
    ],
    [],
  )
  const gone = hiddenRows(mixed)
  const all = readingRows(mixed, [], gone, {})

  test('For you holds what is addressed to the owner, Agent output the rest', () => {
    expect(rowsOfTab(all, 'for-you').map((item) => item.key)).toEqual(['a:mine'])
    expect(
      rowsOfTab(all, 'agent')
        .map((item) => item.key)
        .sort(),
    ).toEqual(['a:copy', 'a:theirs'])
  })

  test("the default view keeps a lead's evidence for its tab and leaves a replaced copy to Show all", () => {
    const keep = (on: boolean) =>
      readingListed(mixed, gone, on)
        .map((r) => r.artifact.id)
        .sort()
    expect(gone.get('theirs')).toBe('evidence')
    expect(gone.get('copy')).toBe('superseded')
    expect(keep(false)).toEqual(['mine', 'theirs'])
    expect(keep(true)).toEqual(['copy', 'mine', 'theirs'])
  })

  test('the search finds titles by every word, in any case', () => {
    expect(
      searched(all, 'RETENTION')
        .map((item) => item.key)
        .sort(),
    ).toEqual(['a:copy', 'a:mine'])
    expect(searched(all, 'notes evidence')).toEqual([])
    expect(searched(all, '  ')).toHaveLength(all.length)
  })
})

describe('when the owner looked', () => {
  test('never, or how long ago and at which revision', () => {
    const [unopened] = readingRows(rowsOf([artifact('n', fresh, never)], []), [], new Map(), {})
    if (!unopened) throw new Error('no row')
    expect(readWords(unopened, NOW)).toBe('Never')
    expect(readWords({ ...unopened, readAt: Date.parse(fresh), readRevision: 2 }, NOW)).toBe('1 d ago · Rev 2')
    expect(readWords({ ...unopened, readAt: Date.parse(fresh), readRevision: null }, NOW)).toBe('1 d ago')
  })
})

describe('addresses and keys', () => {
  test('an address names the item it opens', () => {
    expect(keyOfPath('/artifacts/a1')).toBe('a:a1')
    expect(keyOfPath('/artifacts/collections/c1')).toBe('c:c1')
    expect(keyOfPath('/documents/reading')).toBeNull()
    expect(keyOfPath('/projects/argo/plan')).toBeNull()
  })

  test('a key gives back what it opens', () => {
    expect(idOfKey('a:a1')).toEqual({ kind: 'artifact', id: 'a1' })
    expect(idOfKey('c:c1')).toEqual({ kind: 'collection', id: 'c1' })
  })
})
