import { describe, expect, test } from 'bun:test'
import type { ArtifactList } from '@software-factory/contract'
import { type Collection, entriesOf, hiddenRows, listedRows, rowsOf } from '../src/lib/artifacts.ts'
import {
  changedItems,
  datedItems,
  firstKey,
  keyOfPath,
  periodOf,
  shelves,
  subjectShown,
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

const artifact = (id: string, createdAt: string, seen: Seen, repo = 'argo'): Artifact => ({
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
  readRevision: null,
  forOwner: false,
  revisions: [],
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

describe('changedItems', () => {
  const items = changedItems(rows, entries, hidden, {}, NOW)

  test('holds what is new or changed, a collection for its pages, never an old unopened one', () => {
    expect(items.map((i) => i.subject.key).sort()).toEqual(['a:new', 'a:revised', 'c:shelf'])
  })

  test('says the change in words, with how many more', () => {
    expect(items.find((i) => i.subject.key === 'a:revised')?.words).toBe('Revision 2: 4507 shipped (+1 more)')
    expect(items.find((i) => i.subject.key === 'a:new')).toMatchObject({ words: 'New', isNew: true })
  })

  test('leaves a Decision to Needs you', () => {
    const decision = rowsOf([{ ...artifact('decision_1', fresh, never), kind: 'decision' }], [])
    expect(changedItems(decision, [], new Map(), {}, NOW)).toEqual([])
  })

  test("never lists a lead's evidence, alone or as a collection; Show all lists it", () => {
    const evidence = { ...artifact('evidence', fresh, never), issueId: 'issue_1' }
    const page = { ...artifact('page', fresh, never), issueId: 'issue_1' }
    const mine = rowsOf([evidence, page, artifact('report', fresh, never)], [])
    const held = entriesOf([collection('proof', null, ['page'], revised)], mine)
    const left = hiddenRows(mine)
    expect(changedItems(mine, held, left, {}, NOW).map((i) => i.subject.key)).toEqual(['a:report'])
    expect(left.get('evidence')).toBe('evidence')
    const keys = (all: boolean) => datedItems(listedRows(mine, all), held, left, {}).map((d) => d.subject.key)
    expect(keys(false)).not.toContain('a:evidence')
    expect(keys(true)).toContain('a:evidence')
  })

  test('follows the filters', () => {
    expect(changedItems(rows, entries, hidden, { project: 'other' }, NOW)).toEqual([])
  })
})

describe('shelves and dates', () => {
  test('the pinned collections are the shelves; the rest is by date, members through their collection', () => {
    expect(shelves(entries, {}).map((e) => e.collection.id)).toEqual(['shelf'])
    const dated = datedItems(rows, entries, hidden, {})
    expect(dated.map((d) => d.subject.key)).not.toContain('a:member')
    expect(dated.map((d) => d.subject.key)).toContain('c:loose')
  })

  test('periods are cut at Monday', () => {
    expect(periodOf(NOW, NOW)).toBe('This week')
    expect(periodOf(Date.parse('2026-11-25T12:00:00.000Z'), NOW)).toBe('Last week')
    expect(periodOf(Date.parse(old), NOW)).toBe('Earlier')
  })

  test('the first item shown is the first the list draws', () => {
    const changed = changedItems(rows, entries, hidden, {}, NOW)
    expect(firstKey(changed, shelves(entries, {}), [])).toBe(changed[0]?.subject.key)
    expect(firstKey([], shelves(entries, {}), [])).toBe('c:shelf')
    expect(firstKey([], [], [])).toBeUndefined()
  })

  test('an address names the item it opens', () => {
    expect(keyOfPath('/artifacts/a1')).toBe('a:a1')
    expect(keyOfPath('/artifacts/collections/c1')).toBe('c:c1')
    expect(keyOfPath('/reading')).toBeNull()
    expect(keyOfPath('/projects/argo/plan')).toBeNull()
  })

  test('an item kept from earlier in the visit still passes the filters or leaves', () => {
    const [item] = changedItems(rows, entries, hidden, {}, NOW)
    if (!item) throw new Error('no item')
    expect(subjectShown(item.subject, { project: 'argo' })).toBe(true)
    expect(subjectShown(item.subject, { project: 'other' })).toBe(false)
  })
})
