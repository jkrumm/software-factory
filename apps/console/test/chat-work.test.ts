import { expect, test } from 'bun:test'
import type { AtWorkAgent } from '@software-factory/contract'
import {
  cellsOf,
  type ChatWork,
  dayOf,
  decidedOf,
  differently,
  laterWords,
  reasonWords,
  SAID_ROW,
  stripShown,
  workGroups,
} from '../src/lib/chat-work.ts'

const NOW = Date.parse('2026-12-29T12:00:00Z')
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * 3_600_000).toISOString()

const change = (issue: number, over: Partial<ChatWork> = {}): ChatWork => ({
  ref: { issue: `issue_${issue}`, key: null, plan: null, short: `change ${issue}`, title: `change ${issue}` },
  group: 'atWork',
  station: 'building',
  since: at(1),
  orderedAt: at(3),
  begunAt: at(2),
  liveAt: null,
  say: null,
  usualMinutes: null,
  cause: null,
  seat: null,
  question: null,
  outcome: null,
  result: null,
  picture: false,
  ...over,
})

const waits = (issue: number, kind: 'room' | 'agents_at_once', over: Partial<ChatWork> = {}): ChatWork =>
  change(issue, {
    group: 'waits',
    station: 'queued',
    begunAt: null,
    waitCause: { kind, on: [], until: null, by: 'machine' },
    ...over,
  })

test('a change can start only where a free agent of the host is missing, and a stuck one stands first', () => {
  const groups = workGroups(
    [
      change(1),
      change(2),
      waits(3, 'room'),
      waits(4, 'agents_at_once'),
      waits(5, 'agents_at_once', { cause: 'At work (stalled): the check gives no answer', stalled: true }),
      change(6, { group: 'done', station: 'shipped' }),
    ],
    [{ issue: 'issue_2', stuck: true } as AtWorkAgent],
  )
  const issues = (rows: typeof groups.atWork) => rows.map((row) => row.one.ref.issue)
  expect(issues(groups.atWork)).toEqual(['issue_2', 'issue_5', 'issue_1'])
  expect(issues(groups.canStart)).toEqual(['issue_3'])
  expect(issues(groups.cannotStart)).toEqual(['issue_4'])
  expect(issues(groups.done)).toEqual(['issue_6'])
})

test('a change that waits for him is asked, not at work', () => {
  const groups = workGroups([change(1, { group: 'asks', station: 'building' }), change(2)], [])
  expect(groups.asks.map((row) => row.one.ref.issue)).toEqual(['issue_1'])
  expect(groups.atWork.map((row) => row.one.ref.issue)).toEqual(['issue_2'])
})

test('one cell a change in the order done, stuck, asks, at work, can start, later; none under eight', () => {
  const work = [
    waits(1, 'agents_at_once'),
    waits(2, 'room'),
    change(3),
    change(4, { group: 'asks' }),
    change(5, { stalled: true }),
    change(6, { group: 'done', station: 'shipped' }),
  ]
  const cells = cellsOf(workGroups(work, []), 3)
  expect(cells.map((cell) => cell.state)).toEqual([
    'shipped',
    'shipped',
    'shipped',
    'stuck',
    'asks',
    'working',
    'ready',
    'blocked',
  ])
  expect(cells.slice(0, 2).map((cell) => cell.row)).toEqual([null, null])
  expect(cellsOf(workGroups(work, []), 1)).toHaveLength(0)
})

test('the side is a strip while nothing moves, unless he or the address says otherwise', () => {
  const still = workGroups([waits(1, 'agents_at_once'), change(2, { group: 'done' })], [])
  const moving = workGroups([change(1)], [])
  expect(stripShown({ choice: '', groups: still, asked: false })).toBe(true)
  expect(stripShown({ choice: '', groups: still, asked: true })).toBe(false)
  expect(stripShown({ choice: '', groups: moving, asked: false })).toBe(false)
  expect(stripShown({ choice: 'open', groups: still, asked: false })).toBe(false)
  expect(stripShown({ choice: 'strip', groups: moving, asked: true })).toBe(true)
})

test('a choice taken for him is taken back in words', () => {
  const [row] = decidedOf([
    change(1, {
      station: 'shipped',
      decided: [{ text: 'One inbox. Revert: split', choice: 'One inbox', revert: 'split' }],
    }),
  ])
  expect(row).toMatchObject({ choice: 'One inbox', change: 'change 1', live: true })
  expect(row && differently(row)).toBe('Do it differently (issue_1: One inbox): ')
})

test('the day of a chat: the wait, then the work, and his messages; what ended before it is left out', () => {
  const groups = workGroups(
    [change(1), change(2, { group: 'done', orderedAt: at(50), begunAt: at(49), liveAt: at(48) })],
    [],
  )
  const spans = dayOf(
    groups,
    [
      { at: at(4), text: 'Do it' },
      { at: at(40), text: 'Old' },
    ],
    NOW,
  )
  expect(spans.map((one) => [one.row, one.kind])).toEqual([
    [SAID_ROW, 'said'],
    ['1', 'wait'],
    ['1', 'work'],
  ])
  expect(dayOf(workGroups([], []), [{ at: at(1), text: 'Hello' }], NOW)).toEqual([])
})

test('a reason names a change or a date, and nothing else is said on a row', () => {
  const on = (short: string) => ({ kind: 'change', id: 'issue_9', short, title: short, product: 'basalt' }) as const
  const wait = { kind: 'change', on: [on('Phone tables'), on('Scroll holds')], until: null, by: 'machine' } as const
  const date = () => '3 Jan'
  expect(reasonWords(change(1, { waitCause: { ...wait, on: [...wait.on] } }), date)).toBe(
    'after Phone tables and 1 more',
  )
  expect(reasonWords(change(2, { waitCause: { kind: 'date', on: [], until: at(-48), by: 'machine' } }), date)).toBe(
    'until 3 Jan',
  )
  expect(reasonWords(waits(3, 'agents_at_once', { cause: 'Five agents at once' }), date)).toBeNull()
})

test('the head of Later counts the planned and those that wait for a change', () => {
  const on = [{ kind: 'change', id: 'issue_9', short: 'x', title: 'x', product: 'basalt' }] as const
  const planned = waits(0, 'agents_at_once', {
    ref: { issue: null, key: 'k', plan: 'p', short: 'later step', title: 'later step' },
  })
  const held = waits(2, 'agents_at_once', { waitCause: { kind: 'change', on: [...on], until: null, by: 'machine' } })
  expect(laterWords(workGroups([planned, held], []).cannotStart)).toBe('Later: 1 planned, 1 waits for a change')
  expect(laterWords(workGroups([waits(3, 'agents_at_once')], []).cannotStart)).toBe('Later')
})
