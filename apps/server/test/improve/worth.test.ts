import { dayWords } from '@software-factory/contract'
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { statusOf } from '../../src/app/loops/finders.ts'
import {
  findings,
  keyOf,
  planInsights,
  type StandingInsight,
  type WorthFacts,
} from '../../src/domains/improve/worth.ts'

const NOW = new Date('2026-12-25T12:00:00Z')
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000)

const NONE: WorthFacts = {
  live: [],
  paused: [],
  decisions: [],
  causes: [],
  redone: [],
  finders: [],
  use: { product: 'p', refusedToChats: [], refusedCalls: [], slowAnswers: { count: 0, of: 0, longestMs: 0 } },
}
const found = (facts: Partial<WorthFacts>) => findings({ ...NONE, ...facts }, NOW)
const rules = (facts: Partial<WorthFacts>) => found(facts).candidates.map((one) => [one.rule, one.product, one.figure])
const repo = (behind: number | null, days: number, name = 'app') => ({
  product: 'p',
  repo: name,
  behind,
  waitingSince: ago(days),
  unread: false,
})

describe('each rule, just under and over its mark', () => {
  test('not live: 50 changes over the repos of a product, or 14 days behind', () => {
    expect(rules({ live: [repo(30, 13), repo(19, 1, 'lib')] })).toEqual([])
    expect(rules({ live: [repo(30, 13), repo(20, 1, 'lib')] })).toEqual([['not-live', 'p', 50]])
    expect(rules({ live: [repo(1, 14)] })).toEqual([['not-live', 'p', 1]])
    expect(rules({ live: [repo(0, 90)] })).toEqual([])
  })

  test('paused and still changing', () => {
    const paused = { product: 'p', since: ago(3) }
    expect(rules({ paused: [{ ...paused, changed: 0 }] })).toEqual([])
    const [one] = found({ paused: [{ ...paused, changed: 1 }] }).candidates
    expect(one).toMatchObject({ rule: 'paused-changing', figure: 1, act: 'Stop all work there.' })
    expect(one?.done).toContain(dayWords('2026-12-22T12:00:00Z'))
  })

  test('a figure of a decision is missed or due', () => {
    const row = { product: 'p', plan: 'a/b', title: 'The plan', why: 'due' as const, date: '2026-12-01' }
    expect(rules({ decisions: [] })).toEqual([])
    expect(rules({ decisions: [row, { ...row, why: 'missed' }] })).toEqual([['decision-due', 'p', 2]])
  })

  test('a claim that counts one says it in the singular', () => {
    const row = { product: 'p', plan: 'a/b', title: 'The plan', why: 'due' as const, date: '2026-12-01' }
    const claims = found({
      live: [repo(1, 14)],
      paused: [{ product: 'p', since: ago(3), changed: 1 }],
      decisions: [row],
    }).candidates.map((one) => one.claim)
    expect(claims).toEqual([
      '1 shipped change of p is not live for its users.',
      'p is paused and 1 change shipped there since.',
      '1 figure of a decision on p is missed or due, of "The plan".',
    ])
  })

  test('one need five times', () => {
    const need = { product: 'p', summary: 'Sign in' }
    expect(rules({ causes: [{ ...need, episodes: 4 }] })).toEqual([])
    expect(
      rules({
        causes: [
          { ...need, episodes: 5 },
          { ...need, summary: 'Other', episodes: 7 },
        ],
      }),
    ).toEqual([['need-again', 'p', 7]])
  })

  test('done twice at twice the rest, from 30 changes on', () => {
    const rest = { product: 'q', due: 100, followed: 10 }
    expect(rules({ redone: [{ product: 'p', due: 29, followed: 29 }, rest] })).toEqual([])
    expect(rules({ redone: [{ product: 'p', due: 30, followed: 5 }, rest] })).toEqual([])
    expect(rules({ redone: [{ product: 'p', due: 30, followed: 6 }, rest] })).toEqual([['redone', 'p', 0.2]])
    expect(rules({ redone: [{ product: 'p', due: 30, followed: 30 }] })).toEqual([])
  })

  test('a finder with 20 findings of which under a tenth moved', () => {
    const finder = { product: 'p', finder: 'deps', mutedUntil: null }
    expect(rules({ finders: [{ ...finder, judged: 19, moved: 0 }] })).toEqual([])
    expect(rules({ finders: [{ ...finder, judged: 20, moved: 2 }] })).toEqual([])
    expect(rules({ finders: [{ ...finder, judged: 20, moved: 1 }] })).toEqual([['finder-noise', 'p', 19]])
    const muted = found({ finders: [{ ...finder, judged: 20, moved: 0, mutedUntil: ago(-3) }] }).candidates[0]
    expect(muted?.done).toContain(dayWords('2026-12-28T12:00:00Z'))
  })
})

test('a finder that is never gated is never called muted', () => {
  const closed = Array.from({ length: 10 }, (_, n) => ({
    issue: `issue_${n + 1}`,
    filedAt: ago(2),
    closedAt: ago(1),
    outcome: 'dropped' as const,
    verdict: 'unmeasured' as const,
    repo: 'app',
    keys: [],
  }))
  expect(statusOf({ loop: 'hygiene', class: 'deps', issues: closed }, NOW).status).toBe('muted')
  expect(statusOf({ loop: 'basalt', class: 'bump', issues: closed }, NOW).status).toBe('open')
})

describe('how an insight lives', () => {
  const twice = found({ causes: [{ product: 'p', summary: 'Sign in', episodes: 6 }] })
  const standing: StandingInsight = { id: 1, rule: 'need-again', product: 'p', figure: 6, done: null }
  const none = new Map<string, number>()

  test('the same one found again is the same one', () => {
    expect(planInsights(twice, [], none).open).toHaveLength(1)
    const again = planInsights(twice, [standing], none)
    expect([again.open.length, again.still.map((one) => one.id), again.end]).toEqual([0, [1], []])
  })

  test('one that is no longer true ends; one the factory acted on ends as acted', () => {
    expect(planInsights(found({}), [standing], none).end).toEqual([{ id: 1, how: 'no longer true' }])
    expect(planInsights(found({}), [{ ...standing, done: 'Muted.' }], none).end).toEqual([{ id: 1, how: 'acted' }])
    // a lifted pause acted on nothing
    const paused: StandingInsight = { ...standing, rule: 'paused-changing', done: 'Held.' }
    expect(planInsights(found({}), [paused], none).end).toEqual([{ id: 1, how: 'no longer true' }])
  })

  test('not useful holds until the figure is half as bad again', () => {
    const at = (figure: number) => new Map([[keyOf(standing), figure]])
    expect(planInsights(twice, [], at(5)).open).toHaveLength(0)
    expect(planInsights(twice, [], at(4)).open).toHaveLength(1)
    // a share cannot be half as bad again past two thirds: all of them brings it back
    const rest = { product: 'q', due: 100, followed: 10 }
    const all = found({ redone: [{ product: 'p', due: 30, followed: 30 }, rest] })
    expect(planInsights(all, [], new Map([[keyOf({ rule: 'redone', product: 'p' }), 0.83]])).open).toHaveLength(1)
  })

  test('a product whose live state cannot be read keeps its insight', () => {
    const live: StandingInsight = { id: 2, rule: 'not-live', product: 'p', figure: 60, done: null }
    const unread = found({ live: [{ ...repo(null, 1), unread: true }] })
    expect(planInsights(unread, [live], none).end).toEqual([])
    // a repo with no ship ever seen live is not known for good: it holds nothing open
    expect(planInsights(found({ live: [repo(null, 1)] }), [live], none).end).toEqual([{ id: 2, how: 'no longer true' }])
  })
})

describe('how the factory is used', () => {
  const use = (part: Partial<WorthFacts['use']>) => ({ use: { ...NONE.use, ...part } })
  // dayWords writes the year unless it is this year, so the clock is read as NOW's
  afterEach(() => setSystemTime())

  test('a call refused to chats on two days, not on one', () => {
    const one = { operation: 'queue.order', days: 2, times: 3 }
    expect(rules(use({ refusedToChats: [one, { operation: 'issue.new', days: 1, times: 50 }] }))).toEqual([
      ['chat-refused', 'p', 3],
    ])
    expect(found(use({ refusedToChats: [one] })).candidates[0]?.claim).toBe(
      'Chats were refused "queue order" 3 times, on 2 days.',
    )
    expect(rules(use({ refusedToChats: [{ ...one, days: 1 }] }))).toEqual([])
  })

  test('a call refused over 100 times in a day, not at 100', () => {
    setSystemTime(NOW)
    const call = (times: number) => use({ refusedCalls: [{ operation: 'hook.post', day: '2026-12-24', times }] })
    expect(rules(call(101))).toEqual([['call-refused', 'p', 101]])
    expect(found(call(101)).candidates[0]?.claim).toBe(
      `"hook post" was refused 101 times on ${dayWords('2026-12-24')}.`,
    )
    expect(rules(call(100))).toEqual([])
  })

  test('two slow answers, not one', () => {
    const slow = (count: number) => use({ slowAnswers: { count, of: 9, longestMs: 42 * 60_000 } })
    expect(rules(slow(2))).toEqual([['slow-answer', 'p', 2]])
    expect(found(slow(2)).candidates[0]?.claim).toBe(
      '2 of your 9 messages in the chats waited over 5 minutes for an answer, the longest 42 minutes.',
    )
    expect(rules(slow(1))).toEqual([])
  })

  test('a day without any gives nothing', () => {
    expect(rules({})).toEqual([])
  })
})
