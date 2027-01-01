import { describe, expect, test } from 'bun:test'
import { askId, ASK_TEXT } from '../src/domains/threads/ending.ts'
import { joinText } from '../src/domains/threads/moves.ts'
import {
  builtText,
  type PlanLook,
  planNewsId,
  planNewsText,
  planStillId,
  planStillText,
} from '../src/domains/threads/news.ts'
import { lookAsk, type Ordered, orderNews, type Shipped, shipLine } from '../src/domains/threads/orders.ts'
import { endId, endText, lookId, lookText, type Rhythm } from '../src/domains/threads/rhythm.ts'
import { OWN_IDS } from '../src/domains/threads/thread.ts'
import { toldLine } from '../src/domains/threads/told.ts'

const at = new Date('2026-12-28T15:07:00Z')
const since = new Date('2026-12-28T13:00:00Z')
const said = (id: string, text: string) => toldLine({ author: 'factory', kind: 'message', id, text })

const one = (n: number, over: Partial<Ordered> = {}): Ordered => ({
  issue: `issue_${n}`,
  title: `Thing ${n}`,
  outcome: 'done',
  closedAt: at,
  waits: false,
  ...over,
})
const news = (...issues: Ordered[]) =>
  orderNews({ thread: 93, message: 436, issues }, since).map(({ id, text }) => said(id, text))

const look = (state: 'over' | 'stopped'): PlanLook => ({
  ref: 'software-factory/talk',
  name: 'Talk (the chats)',
  state,
  holds: false,
  until: null,
  since: null,
  rows: [],
  card: null,
  still: null,
})

const rhythm: Rhythm = {
  thread: 93,
  every: 60,
  until: '2026-12-31',
  from: null,
  to: null,
  what: 'the queue',
  madeAt: at,
  lastSlot: null,
}

describe('the sentence of what the factory tells an agent', () => {
  test('what was ordered has ended', () => {
    expect(news(one(1), one(2), one(3), one(4), one(5), one(6))).toEqual(['6 of the 6 things ordered here are live'])
    expect(news(one(1), one(2, { outcome: 'cancelled' }))).toEqual(['1 of the 2 things ordered here is live'])
    expect(news(one(1, { outcome: 'dropped' }), one(2, { outcome: 'dropped' }))).toEqual([
      'None of the 2 things ordered here is live',
    ])
    expect(news(one(1))).toEqual(['The thing ordered here is live'])
  })

  test('one of it ended without its result', () => {
    const open = one(2, { outcome: null, closedAt: null })
    expect(news(one(1, { outcome: 'dropped' }), open)).toEqual(['One thing ordered here ended without its result'])
    expect(news(one(1, { outcome: 'cancelled' }), open)).toEqual(['One thing ordered here was taken back'])
  })

  test('one of it waits for him', () => {
    expect(news(one(1, { outcome: null, closedAt: null, waits: true }))).toEqual([
      'One thing ordered here waits for you',
    ])
  })

  test('its plan is over, or stopped', () => {
    const over = look('over')
    expect(said(planNewsId(over, at), planNewsText(over))).toBe('The plan Talk (the chats) is built')
    const stopped = look('stopped')
    expect(said(planNewsId(stopped, at), planNewsText(stopped))).toBe('The plan Talk (the chats) has stopped')
  })

  test('a step of its plan stands still', () => {
    const plan = look('stopped')
    const still = {
      id: 'issue_7',
      key: 'talk-voice',
      title: 'Voice (spoken): the box',
      words: 'ready since 09:00, held by the host (load)',
      since,
      behind: 1,
    }
    const text = planStillText(plan, still)
    expect(text).toBe(
      'Plan Talk (the chats) (software-factory/talk): talk-voice Voice (spoken): the box stands still: ready since 09:00, ' +
        'held by the host (load). 1 step waits behind it. Do what you may to free it, else tell him in one line what holds ' +
        'it and when it ends.',
    )
    expect(planStillText(plan, { ...still, behind: 3 })).toContain('. 3 steps wait behind it. ')
    expect(said(planStillId(plan, still), text)).toBe('A step of the plan Talk (the chats) stands still')
  })

  test('its rhythm looks, or ends', () => {
    expect(said(lookId(93, at), lookText(rhythm))).toBe('Time for its regular look')
    expect(said(endId(rhythm), endText(rhythm))).toBe('Its regular look has ended')
  })

  test('it is asked to close', () => {
    expect(said(askId(93, at), ASK_TEXT)).toBe('Nothing is open, so it was asked to close the chat')
  })

  test('a chat was joined into it', () => {
    const text = joinText({ from: 12, title: 'The walk', theirs: '', ours: '' })
    expect(said(`${OWN_IDS}join:12:${at.toISOString()}`, text)).toBe('The chat “The walk” was joined into this one')
  })

  test('a done Issue of a set says what its ship shows, where and in which version', () => {
    const ship: Shipped = {
      result: 'Mail saves at once.',
      look: '/mail',
      tried: 'live',
      commit: 'abcdef1234567890',
      seenBy: 'him',
    }
    const ships = new Map<string, Shipped>([
      ['issue_1', ship],
      ['issue_2', { result: null, look: null, tried: null, commit: null, seenBy: null }],
    ])
    const [over] = orderNews({ thread: 93, message: 436, issues: [one(1), one(2)] }, since, ships)
    expect(over?.text).toBe(
      'Everything you filed on message #436 has ended:\n' +
        '- done: Thing 1 (issue_1): Mail saves at once. · /mail · version abcdef123 · tried live\n' +
        '- done: Thing 2 (issue_2): no look address · version not recorded · not tried',
    )
    expect(said(over?.id ?? '', over?.text ?? '')).toBe('2 of the 2 things ordered here are live')
  })

  test('a two-line result counts once, and a result is cut at 240 characters', () => {
    const line = shipLine({ result: 'Mail saves\n- done: x', look: null, tried: null, commit: null, seenBy: null })
    expect(line.startsWith('Mail saves - done: x · ')).toBe(true)
    const [over] = orderNews(
      { thread: 93, message: 436, issues: [one(1)] },
      since,
      new Map([['issue_1', { result: 'Mail saves\n- done: x', look: null, tried: null, commit: null, seenBy: null }]]),
    )
    expect(over?.text.split('\n').filter((text) => text.startsWith('- done: '))).toHaveLength(1)
    expect(said(over?.id ?? '', over?.text ?? '')).toBe('The thing ordered here is live')
    const long = shipLine({ result: 'x'.repeat(300), look: null, tried: 'tested', commit: null, seenBy: null })
    expect(long).toBe(`${'x'.repeat(239)}… · no look address · version not recorded · tried in tests`)
  })

  test('no other message has one', () => {
    expect(toldLine({ author: 'owner', kind: 'message', id: 'order:1:over:x', text: '' })).toBeUndefined()
    expect(toldLine({ author: 'factory', kind: 'news', id: `${OWN_IDS}pace:93`, text: '' })).toBeUndefined()
  })
})

describe('the sentence of the steps of a plan that are done', () => {
  test('the count is said, one step or many', () => {
    const id = `plan:software-factory/talk:built:${at.toISOString()}`
    const many =
      'Plan Talk (the chats) (software-factory/talk): 3 steps are done since the last word:\n- done: Thing 1 (issue_1)'
    expect(said(id, many)).toBe('3 steps of the plan Talk (the chats) are done')
    const one =
      'Plan Talk (the chats) (software-factory/talk): 1 step is done since the last word:\n- done: Thing 1 (issue_1)'
    expect(said(id, one)).toBe('1 step of the plan Talk (the chats) is done')
  })
})

describe('the pages a built message asks to be looked at', () => {
  const ref = 'software-factory/talk'
  const ship = (over: Partial<Shipped> = {}): Shipped => ({
    result: 'Mail saves at once.',
    look: 'https://example.com/mail',
    tried: 'live',
    commit: null,
    seenBy: 'him',
    ...over,
  })
  const step = (n: number, over: Partial<Shipped> = {}) => ({
    issue: `issue_${n}`,
    title: `Thing ${n}`,
    ship: ship(over),
  })
  const pages = (text: string) => text.split('\n').slice(1)

  test('of a page and a library step, the page alone', () => {
    expect(lookAsk([step(1), step(2, { seenBy: 'library' })], ref)).toBe(
      "Look at these before you answer him: in 6 minutes and 60 tool calls at most, at phone width open the app's first page and tap your way to each, take one picture there and one of its address at 1800 wide, and check the pictures for what its line names. Open no other page and try an act it names with one click. Every command counts, also one inside a script: tap by the visible words, dump no page after a picture and read each picture once; is one not right, file one repair for all of it with `factory issue new --plan software-factory/talk`.\n" +
        '- Thing 1 (issue_1): Mail saves at once.; wide: https://example.com/mail',
    )
  })

  test('others see it, or the ship says no word of who does', () => {
    expect(pages(lookAsk([step(1, { seenBy: 'others' }), step(2, { seenBy: null })], ref))).toHaveLength(2)
  })

  test('of seven pages, the newest five', () => {
    const asked = pages(
      lookAsk(
        [1, 2, 3, 4, 5, 6, 7].map((n) => step(n)),
        ref,
      ),
    )
    expect(asked.map((line) => line.split(':')[0])).toEqual([3, 4, 5, 6, 7].map((n) => `- Thing ${n} (issue_${n})`))
  })

  test('nothing to open asks for nothing', () => {
    const steps = [
      step(1, { look: 'http://localhost:3000/mail' }),
      step(2, { look: null }),
      step(3, { seenBy: 'nobody' }),
      step(4, { seenBy: 'agents' }),
      { issue: 'issue_5', title: 'Thing 5' },
    ]
    expect(lookAsk(steps, ref)).toBe('')
  })

  test('it stands under the list, and the told sentence counts the steps as before', () => {
    const closed = [1, 2].map((n) => ({ issue: `issue_${n}`, title: `Thing ${n}`, closedAt: at }))
    const ships = new Map([
      ['issue_1', ship()],
      ['issue_2', ship({ seenBy: 'library' })],
    ])
    const text = builtText({ ref, name: 'Talk' }, closed, ships)
    const lines = text.split('\n')
    expect(lines[3]?.startsWith('Look at these before you answer him:')).toBe(true)
    expect(lines.filter((line) => line.startsWith('- done: '))).toHaveLength(2)
    expect(said(`plan:${ref}:built:${at.toISOString()}`, text)).toBe('2 steps of the plan Talk are done')
  })
})
