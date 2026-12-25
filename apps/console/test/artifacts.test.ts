import { describe, expect, test } from 'bun:test'
import type { ArtifactList, ReadIssueCard } from '@software-factory/contract'
import {
  type Collection,
  entriesOf,
  hiddenRows,
  kindCounts,
  projectCounts,
  projectsOfRows,
  rowsOf,
  visibleRows,
} from '../src/lib/artifacts.ts'
import { readingListed } from '../src/lib/reading-list.ts'

type Artifact = ArtifactList['artifacts'][number]

const artifact = (id: string, issueId: string | null, kind: Artifact['kind'], createdAt: string): Artifact => ({
  id,
  issueId,
  repo: issueId ? null : 'brain',
  links: [],
  commentsBy: null,
  retiredAt: null,
  collectionId: null,
  issueClosed: null,
  issueRepo: null,
  changedSinceSeen: null,
  kind,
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
})

const card = (id: number, title: string, repoName: string, state = 'working') =>
  ({ id, title, repoName, state }) as ReadIssueCard

const artifacts = [
  artifact('a1', 'issue_5', 'report', '2026-11-16T10:00:00.000Z'),
  artifact('a2', 'issue_6', 'spec', '2026-11-16T12:00:00.000Z'),
  artifact('a3', 'issue_9', 'report', '2026-11-16T11:00:00.000Z'),
]
const cards = [card(5, 'Review the orb', 'weatherorb'), card(6, 'A spec', 'software-factory')]

describe('rowsOf', () => {
  test('sorts newest first and joins the Issue title and project', () => {
    const rows = rowsOf(artifacts, cards)
    expect(rows.map((r) => r.artifact.id)).toEqual(['a2', 'a3', 'a1'])
    expect(rows[2]).toMatchObject({ issue: '5', issueTitle: 'Review the orb', project: 'weatherorb' })
  })

  test('an Issue the cards do not hold leaves title and project null', () => {
    expect(rowsOf(artifacts, cards)[1]).toMatchObject({ issue: '9', issueTitle: null, project: null })
  })
})

describe('filters and counts', () => {
  const rows = rowsOf(artifacts, cards)

  test('visibleRows applies kind and project together', () => {
    expect(visibleRows(rows, {}).length).toBe(3)
    expect(visibleRows(rows, { kind: 'report' }).length).toBe(2)
    expect(visibleRows(rows, { kind: 'report', project: 'weatherorb' }).map((r) => r.artifact.id)).toEqual(['a1'])
  })

  test('counts follow the other filter', () => {
    expect(kindCounts(rows)).toEqual({ concept: 0, spec: 1, decision: 0, report: 2 })
    expect(kindCounts(rows, 'weatherorb')).toEqual({ concept: 0, spec: 0, decision: 0, report: 1 })
    expect(projectCounts(rows, 'report')).toEqual({ weatherorb: 1 })
  })

  test('projectsOfRows sorts, skips unknown and keeps the filtered one', () => {
    expect(projectsOfRows(rows)).toEqual(['software-factory', 'weatherorb'])
    expect(projectsOfRows(rows, 'argo')).toEqual(['argo', 'software-factory', 'weatherorb'])
  })
})

const titled = (
  id: string,
  issueId: string | null,
  kind: Artifact['kind'],
  createdAt: string,
  title: string,
): Artifact => ({
  ...artifact(id, issueId, kind, createdAt),
  title,
})

describe('what the default view hides', () => {
  const cards2 = [card(5, 'Open', 'weatherorb'), card(6, 'Done', 'weatherorb', 'closed')]
  const set = [
    titled('old', 'issue_5', 'report', '2026-11-16T09:00:00.000Z', 'Orb: the forecast'),
    titled('new', null, 'report', '2026-11-16T10:00:00.000Z', ' orb: The Forecast '),
    titled('spec-open', 'issue_5', 'spec', '2026-11-16T11:00:00.000Z', 'Open spec'),
    titled('spec-closed', 'issue_6', 'spec', '2026-11-16T12:00:00.000Z', 'Closed spec'),
    titled('report-closed', 'issue_6', 'report', '2026-11-16T13:00:00.000Z', 'A report of a closed Issue'),
    titled('decision-closed', 'issue_6', 'decision', '2026-11-16T14:00:00.000Z', 'Closed decision'),
  ].map((a) => (a.issueId === null ? { ...a, repo: 'weatherorb' } : a))
  const rows = rowsOf(set, cards2)

  test("an Issue's Report is lead evidence; a Spec or Decision of a closed Issue is closed", () => {
    expect(Object.fromEntries(hiddenRows(rows))).toEqual({
      old: 'evidence',
      'report-closed': 'evidence',
      'spec-closed': 'closed',
      'decision-closed': 'closed',
    })
  })

  test('an older copy of the same title in the same project is superseded, and evidence supersedes nothing', () => {
    const copies = (later: string | null) =>
      rowsOf(
        [
          titled('first', null, 'report', '2026-11-16T09:00:00.000Z', 'Orb: the forecast'),
          titled('second', later, 'report', '2026-11-16T10:00:00.000Z', ' orb: The Forecast '),
        ].map((a) => ({ ...a, repo: 'weatherorb', issueRepo: '/work/weatherorb' })),
        [],
      )
    expect(Object.fromEntries(hiddenRows(copies(null)))).toEqual({ first: 'superseded' })
    expect(Object.fromEntries(hiddenRows(copies('issue_5')))).toEqual({ second: 'evidence' })
  })

  test('Show all lists every row, the default view all but the closed and replaced ones', () => {
    const hidden = hiddenRows(rows)
    // lead evidence has its own tab, so the default view keeps it
    expect(
      readingListed(rows, hidden, false)
        .map((r) => r.artifact.id)
        .sort(),
    ).toEqual(['new', 'old', 'report-closed', 'spec-open'])
    expect(readingListed(rows, hidden, true)).toHaveLength(6)
  })

  test('an Issue the cards do not reach is closed and has its project from the list itself', () => {
    const old = rowsOf(
      [
        {
          ...titled('old-spec', 'issue_3', 'spec', '2026-11-16T09:00:00.000Z', 'An old spec'),
          issueClosed: true,
          issueRepo: '/work/argo',
        },
        {
          ...titled('live-spec', 'issue_4', 'spec', '2026-11-16T10:00:00.000Z', 'A live spec'),
          issueClosed: false,
          issueRepo: '/work/argo',
        },
      ],
      [],
    )
    expect(old.map((r) => r.project)).toEqual(['argo', 'argo'])
    expect(Object.fromEntries(hiddenRows(old))).toEqual({ 'old-spec': 'closed' })
  })

  test('an artifact with no known project is never taken for a copy', () => {
    const lone = rowsOf(
      [
        titled('a', 'issue_9', 'spec', '2026-11-16T09:00:00.000Z', 'Same'),
        titled('b', 'issue_9', 'spec', '2026-11-16T10:00:00.000Z', 'Same'),
      ],
      [],
    )
    expect(hiddenRows(lone).size).toBe(0)
  })
})

describe('collections', () => {
  test('a page of a collection the list no longer holds is left out of its members', () => {
    const rows = rowsOf([titled('m1', null, 'report', '2026-11-16T09:00:00.000Z', 'Page one')], [])
    const collection: Collection = {
      id: 'c1',
      title: 'Collection c1',
      repo: 'weatherorb',
      lead: 'm1',
      pinnedAt: null,
      createdAt: '2026-11-16T08:00:00.000Z',
      members: ['m1', 'retired'],
      memberCount: 2,
      lastChange: null,
      openComments: 0,
      revisionCount: 0,
      latestRevisionAt: null,
      readAt: null,
      forOwner: false,
      changedSinceSeen: { seenAt: null, changes: [] },
    }
    expect(entriesOf([collection], rows)[0]?.members.map((r) => r.artifact.id)).toEqual(['m1'])
  })
})
