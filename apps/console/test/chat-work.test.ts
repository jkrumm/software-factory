import { expect, test } from 'bun:test'
import type { AtWorkAgent } from '@software-factory/contract'
import {
  agentsRun,
  causeWords,
  type ChatWork,
  dayOf,
  decidedOf,
  differently,
  SAID_ROW,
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

test('the model the agents run on, before and after the start', () => {
  const seat = { tier: 'sonnet', effort: 'medium', name: 'Sonnet, medium' }
  expect(agentsRun([change(1, { seat })])).toBe('The agents run on Sonnet, medium')
  expect(agentsRun([waits(1, 'room', { seat })])).toBe('The agents will run on Sonnet, medium')
  expect(agentsRun([change(1, { group: 'done', seat })])).toBeNull()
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

test('a wait for changes names them, any other says the factory sentence', () => {
  const on = (short: string) => ({ kind: 'change', id: 'issue_9', short, title: short, product: 'basalt' }) as const
  const wait = { kind: 'change', on: [on('Phone tables'), on('Scroll holds')], until: null, by: 'machine' } as const
  expect(causeWords(change(1, { cause: 'Long', waitCause: { ...wait, on: [...wait.on] } }))).toBe(
    'Waits for Phone tables and 1 more',
  )
  expect(causeWords(change(2, { cause: 'Not filed yet.' }))).toBe('Not filed yet.')
})
