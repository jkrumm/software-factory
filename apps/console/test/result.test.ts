import { expect, test } from 'bun:test'
import type { MarkView, ShippedLine } from '@software-factory/contract'
import { markStand, marksOfResult, openFirst, pinOf, sideView, stillArriving, triedWords } from '../src/lib/result.ts'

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

test('open marks come first', () => {
  const items = [{ mark: mark({ disposition: 'applied' }) }, { mark: mark() }]
  expect(openFirst(items).map((one) => one.mark.disposition)).toEqual([null, 'applied'])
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

const beside = {
  standing: false,
  lines: [{ issue: 'issue_2', picture: true }] as ShippedLine[],
  asked: '',
  tab: 'talk' as const,
  full: false,
  wide: true,
  work: 'none' as const,
  docs: false,
  notes: false,
}

test('a tab stands only where it holds something, and with none the talk is alone', () => {
  expect(sideView({ ...beside, lines: [] })).toMatchObject({ tabs: ['talk'], side: null, shownTab: 'talk' })
  expect(sideView({ ...beside, work: 'open', notes: true })).toMatchObject({
    tabs: ['talk', 'work', 'result', 'notes'],
    side: 'work',
  })
  // nothing open: what came out stands there
  expect(sideView({ ...beside, work: 'done' }).side).toBe('result')
  expect(sideView({ ...beside, lines: [], work: 'done' }).side).toBe('work')
  // an address that names an empty tab gets the talk, save the notes, where the first line is written
  expect(sideView({ ...beside, lines: [], tab: 'work' }).shownTab).toBe('talk')
  expect(sideView({ ...beside, lines: [], tab: 'notes' })).toMatchObject({ shownTab: 'notes', side: 'notes' })
})

test('one result opens where the address names it, and Full size on its picture rests the answer keys', () => {
  const of = { ...beside, tab: 'result' as const, asked: '2', full: true }
  expect(sideView(beside).line).toBeNull()
  expect(sideView(of)).toMatchObject({ covers: true, shownTab: 'result', line: { issue: 'issue_2' } })
  expect(sideView({ ...of, standing: true })).toMatchObject({ lines: [], line: null, covers: false, side: null })
  // Just talk has no tabs of its own, written notes or not; an address still opens them
  expect(sideView({ ...of, standing: true, notes: true }).side).toBeNull()
  expect(sideView({ ...of, standing: true, tab: 'notes' }).side).toBe('notes')
  expect(sideView({ ...of, full: false }).covers).toBe(false)
  expect(sideView({ ...of, tab: 'talk', wide: false }).covers).toBe(false)
  expect(sideView({ ...of, lines: undefined }).shownTab).toBe('result')
})
