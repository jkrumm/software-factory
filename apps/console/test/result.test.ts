import { expect, test } from 'bun:test'
import type { MarkView, ShippedLine } from '@software-factory/contract'
import {
  markStand,
  marksOfResult,
  openFirst,
  openResult,
  pinOf,
  resultView,
  stillArriving,
  triedWords,
} from '../src/lib/result.ts'

const mark = (over: Partial<MarkView> = {}): MarkView =>
  ({
    id: 'mark_1',
    chat: 7,
    message: 1,
    comment: 'Too small',
    state: 'sent',
    page: { url: 'https://example.com/mail?x=1', pathname: '/mail' },
    disposition: null,
    issue: null,
    lost: false,
    crops: { before: '/a.png', after: null },
    boundingBox: { x: 100, y: 100, width: 200, height: 100 },
    viewport: { width: 1000, height: 500, dpr: 1 },
    ...over,
  }) as MarkView

test('what the ship says about trying it', () => {
  expect(triedWords({ live: 'the mini', tried: 'live' })).toBe('Live on the mini, tried live')
  expect(triedWords({ live: null, tried: 'live' })).toBe('Tried live')
  expect(triedWords({ live: 'the mini', tried: 'tested' })).toBe('Tested, not tried live')
  expect(triedWords({ live: null, tried: null })).toBeNull()
})

test('where a mark stands', () => {
  expect(markStand(mark(), 'received')).toBe('Sent')
  expect(markStand(mark(), 'reading')).toBe('With the agent')
  expect(markStand(mark({ issue: 9 }), 'answered')).toBe('Being fixed as Issue 9')
  expect(markStand(mark({ issue: 9, disposition: 'applied' }), 'answered')).toBe('Answered')
  expect(markStand(mark({ disposition: 'declined' }), 'answered')).toBe('Declined')
})

test('the marks of a result are those of this chat on its page, in the order sent', () => {
  const marks = [
    mark({ id: 'mark_3' }),
    mark({ id: 'mark_2' }),
    mark({ id: 'mark_4', chat: 8 }),
    mark({ id: 'mark_5', page: { url: 'https://example.com/other', pathname: '/other' } }),
    mark({ id: 'mark_6', state: 'draft' }),
  ]
  expect(marksOfResult(marks, 7, 'https://example.com/mail/').map((one) => one.id)).toEqual(['mark_2', 'mark_3'])
  expect(marksOfResult(marks, 7, 'factory read now')).toEqual([])
})

test('open marks come first, and the newest result opens unless the address names one', () => {
  const items = [{ mark: mark({ disposition: 'applied' }) }, { mark: mark() }]
  expect(openFirst(items).map((one) => one.mark.disposition)).toEqual([null, 'applied'])
  const lines = [{ issue: 'issue_2' }, { issue: 'issue_1' }] as ShippedLine[]
  expect(openResult(lines, '1')?.issue).toBe('issue_1')
  expect(openResult(lines, '')?.issue).toBe('issue_2')
  expect(openResult([], '1')).toBeNull()
})

test('an answer or a crop still to come keeps the marks read', () => {
  expect(stillArriving([mark()])).toBe(true)
  // only a shipped Issue gets a picture of after the fix, and a lost mark gets nothing more
  const before = { before: 'a', after: null }
  expect(stillArriving([mark({ disposition: 'applied', issue: 7, crops: before })])).toBe(true)
  expect(stillArriving([mark({ disposition: 'applied', issue: null, crops: before })])).toBe(false)
  expect(stillArriving([mark({ lost: true, issue: 7 })])).toBe(false)
  expect(markStand(mark({ lost: true, issue: 7 }), null)).toBe('No longer found on the page')
  expect(stillArriving([mark({ disposition: 'applied', crops: { before: 'a', after: 'b' } })])).toBe(false)
  expect(stillArriving([mark({ disposition: 'declined' })])).toBe(false)
})

test('a pin stands at the place on the picture, further down on a tall one', () => {
  expect(pinOf(mark(), { width: 1000, height: 500 })).toEqual({ x: 0.2, y: 0.3 })
  expect(pinOf(mark(), { width: 500, height: 1000 })).toEqual({ x: 0.2, y: 0.075 })
  expect(pinOf(mark({ boundingBox: { x: 0, y: 900, width: 10, height: 10 } }), { width: 1000, height: 500 })).toBeNull()
  expect(pinOf(mark({ viewport: null }), { width: 1000, height: 500 })).toBeNull()
})

test('the standing chat has no result, and only Full size on a picture in sight rests the answer keys', () => {
  const lines = [{ issue: 'issue_2', picture: true }] as ShippedLine[]
  const of = { standing: false, lines, asked: '', tab: 'result' as const, full: true, wide: true }
  expect(resultView(of)).toMatchObject({
    covers: true,
    shownTab: 'result',
    tabs: ['talk', 'plan', 'agents', 'result', 'notes'],
  })
  expect(resultView({ ...of, standing: true })).toMatchObject({
    lines: [],
    line: null,
    covers: false,
    shownTab: 'plan',
  })
  expect(resultView({ ...of, full: false }).covers).toBe(false)
  expect(resultView({ ...of, tab: 'talk', wide: false }).covers).toBe(false)
  expect(resultView({ ...of, lines: undefined }).shownTab).toBe('result')
})
