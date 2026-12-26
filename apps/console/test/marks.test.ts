import { describe, expect, test } from 'bun:test'
import type { MarkView } from '@software-factory/contract'
import {
  answerWords,
  componentPath,
  cropsOf,
  groupMarks,
  keptLine,
  openCount,
  ownMarks,
  viewportWords,
} from '../src/lib/marks.ts'

const mark = (over: Partial<MarkView> = {}): MarkView => ({
  id: 'mark_1',
  repo: 'ivory',
  page: { url: 'https://app.example.test/', pathname: '/' },
  comment: 'The title is too small',
  element: 'h1 "Hello"',
  elementPath: 'main > h1',
  fullPath: null,
  reactComponents: [],
  source: null,
  boundingBox: null,
  viewport: { width: 1800, height: 1200, dpr: 2 },
  state: 'sent',
  batch: 'batch_1',
  issue: 12,
  holder: null,
  chat: null,
  message: null,
  disposition: null,
  note: null,
  reopens: null,
  crops: { before: null, after: null },
  lost: false,
  createdAt: '2026-12-20T10:00:00.000Z',
  sentAt: '2026-12-20T10:01:00.000Z',
  answeredAt: null,
  closedAt: null,
  editedAt: null,
  ...over,
})

const applied = mark({ id: 'mark_2', state: 'answered', disposition: 'applied' })
const declined = mark({ id: 'mark_3', state: 'closed', disposition: 'declined' })
const kept = mark({ id: 'mark_4', state: 'closed', disposition: 'deferred', repo: 'argo' })

describe('what the owner is shown', () => {
  test('never a draft or a test of the path', () => {
    const shown = ownMarks([mark(), mark({ state: 'draft' }), mark({ comment: '  [probe] the path' })])
    expect(shown).toEqual([mark()])
  })

  test('the groups in order, each in the order given, an empty one left out', () => {
    const groups = groupMarks([kept, declined, applied, mark()])
    expect(groups.map((g) => [g.group, g.marks.map((m) => m.id)])).toEqual([
      ['open', ['mark_1']],
      ['answered', ['mark_3', 'mark_2']],
      ['kept', ['mark_4']],
    ])
    expect(groupMarks([mark()]).map((g) => g.group)).toEqual(['open'])
  })

  test('the tab counts the marks with no answer', () => {
    expect(openCount([mark(), mark({ state: 'draft' }), applied, kept])).toBe(1)
  })
})

describe('words', () => {
  test('what became of a mark', () => {
    expect([mark(), applied, declined, kept, mark({ lost: true })].map(answerWords)).toEqual([
      null,
      'Applied',
      'Declined',
      'Kept for the next sitting',
      'No longer found on the page',
    ])
  })

  test('the component path where the page names one, else the element path; the viewport', () => {
    expect(componentPath(mark())).toBe('main > h1')
    expect(componentPath(mark({ reactComponents: ['App', 'Hero'] }))).toBe('App › Hero')
    expect(viewportWords(mark().viewport)).toBe('1800 × 1200')
    expect(viewportWords(null)).toBeNull()
  })

  test('crops: before then after for an applied mark, pending or failed with its reason', () => {
    expect(cropsOf(mark())).toEqual([{ side: 'before', kind: 'pending' }])
    expect(cropsOf(mark({ ...applied, crops: { before: '/data/a.png', after: 'crop failed: no page' } }))).toEqual([
      { side: 'before', kind: 'image', src: '/v1/marks/2/crops/before', alt: 'Before: h1 "Hello"' },
      { side: 'after', kind: 'failed', reason: 'no page' },
    ])
  })
})

describe('the Needs you line', () => {
  test('counts the kept marks and links the newest one’s project', () => {
    expect(keptLine([kept, mark({ ...kept, id: 'mark_5', repo: 'ivory' })])).toEqual({
      text: '2 marks are kept for the next sitting',
      repo: 'argo',
    })
    expect(keptLine([kept])?.text).toBe('1 mark is kept for the next sitting')
  })

  test('is absent with none kept, and follows the project filter', () => {
    expect(keptLine([mark(), applied])).toBeNull()
    expect(keptLine([kept], 'ivory')).toBeNull()
  })
})
