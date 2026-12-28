import { describe, expect, test } from 'bun:test'
import {
  lostOf,
  lostSeconds,
  splitOf,
  usualOf,
  type LostFacts,
  type LostRun,
  type LostSpan,
} from '../../src/domains/improve/lost.ts'

const t = (hhmmss: string): Date => new Date(`2026-12-25T${hhmmss}Z`)
const span = (kind: LostSpan['kind'], from: string, to: string): LostSpan => ({ kind, from: t(from), to: t(to) })
const run = (from: string, to: string, red: boolean, head = 'abc'): LostRun => ({
  from: t(from),
  to: t(to),
  head,
  cause: 'ci',
  window: false,
  step: false,
  red,
  what: 'ci:CI',
  host: null,
  failed: [],
})
const held = (from: string, to: string, head: string): LostRun => ({ ...run(from, to, true, head), window: true })
const passed = (at: string, workflow = 'CI') => ({ head: 'def', workflow, at: t(at), passed: true })
const facts = (over: Partial<LostFacts> = {}): LostFacts => ({
  now: t('13:00:00'),
  runs: [],
  checks: [],
  exhausted: [],
  waits: [],
  hostsFree: [],
  ...over,
})

/** Issue 11232 of basalt-ui, rebuilt from its log: a red known in line, the same red again in the window, a green nobody read. */
const spans: LostSpan[] = [
  // the lead's turn stays open while its land blocks, as the hooks stored it
  span('agent', '11:00:00', '11:51:00'),
  span('ci', '11:20:00', '11:28:00'),
  span('merge_line', '11:21:00', '11:39:36'),
  span('merge_window', '11:39:36', '11:46:19'),
  span('agent', '11:51:00', '11:55:00'),
  span('ci', '11:51:00', '11:59:00'),
  span('merge_line', '12:03:15', '12:04:00'),
]
const theCase = facts({
  runs: [
    run('11:20:00', '11:28:00', true),
    held('11:39:36', '11:46:19', 'rebased'),
    run('11:51:00', '11:59:00', false, 'def'),
  ],
  // the quick workflow of the head passes long before its CI does
  checks: [passed('11:52:07', 'PR Commenter'), passed('11:59:00')],
  exhausted: [{ from: t('11:55:00'), to: t('12:03:00') }],
})

describe('lostOf', () => {
  test('a known red, the same red again and a green nobody read', () => {
    expect(lostSeconds(lostOf(spans, theCase))).toEqual({
      known_red: 11 * 60 + 36,
      same_red: 6 * 60 + 43,
      no_answer: 255,
    })
  })

  test('a clean ship loses nothing', () => {
    const clean = facts({ runs: [run('11:20:00', '11:28:00', false)], checks: [passed('11:28:00')] })
    expect(
      lostOf([span('agent', '11:00:00', '12:00:00'), span('merge_window', '11:30:00', '11:40:00')], clean),
    ).toEqual([])
  })

  test('two causes that claim a stretch count it once', () => {
    const found = lostOf(spans, {
      ...theCase,
      waits: [{ from: t('11:30:00'), to: t('11:41:00'), placement: 'not_sooner' }],
      hostsFree: [t('11:31:00')],
    })
    const sorted = found.toSorted((a, b) => a.from.getTime() - b.from.getTime())
    for (const [i, stretch] of sorted.entries())
      expect(stretch.from.getTime()).toBeGreaterThanOrEqual(sorted[i - 1]?.to.getTime() ?? 0)
    expect(lostSeconds(found).beside_free).toBeUndefined()
  })

  test('a check that stood in line beside a free host, and one that had to stay', () => {
    const waits = [{ from: t('11:00:00'), to: t('11:02:00'), placement: 'free' }]
    expect(lostSeconds(lostOf([], facts({ waits, hostsFree: [t('11:01:00')] })))).toEqual({ beside_free: 120 })
    expect(lostOf([], facts({ waits }))).toEqual([])
    const stays = [{ from: t('11:00:00'), to: t('11:02:00'), placement: 'stays' }]
    expect(lostOf([], facts({ waits: stays, hostsFree: [t('11:01:00')] }))).toEqual([])
  })

  test('a side workflow passing after a red CI is no green', () => {
    const exhausted = [{ from: t('11:59:00'), to: t('12:10:00') }]
    const turn = [span('agent', '12:05:00', '12:08:00')]
    const red = { ...passed('12:00:00'), passed: false }
    expect(lostOf(turn, facts({ checks: [red, passed('12:01:00', 'PR Commenter')], exhausted }))).toEqual([])
    expect(lostOf(turn, facts({ checks: [passed('12:00:00')], exhausted }))).toHaveLength(1)
  })

  test('reads used up after the green, or a green nothing acted on, cost nothing', () => {
    const green = [passed('12:00:00')]
    const later = [{ from: t('12:30:00'), to: t('13:00:00') }]
    const turn = [span('agent', '12:45:00', '12:50:00')]
    expect(lostOf(turn, facts({ checks: green, exhausted: later }))).toEqual([])
    expect(lostOf([], facts({ checks: green, exhausted: [{ from: t('11:59:00'), to: t('12:10:00') }] }))).toEqual([])
    // a reading three minutes after the green still counts, up to the next act
    const late = [{ from: t('12:03:00'), to: t('13:00:00') }]
    expect(lostSeconds(lostOf(turn, facts({ checks: green, exhausted: late })))).toEqual({ no_answer: 45 * 60 })
  })

  test('an open turn has its own step result, and a window that comes back red is heard when it returns', () => {
    const open = [span('agent', '10:00:00', '12:00:00'), span('merge_window', '11:10:00', '11:30:00')]
    expect(lostOf(open, facts({ runs: [{ ...run('10:05:00', '10:10:00', true), step: true }] }))).toEqual([])
    const lined = [...open, span('merge_window', '10:50:00', '11:00:00')]
    expect(lostOf(lined, facts({ runs: [held('10:50:00', '11:00:00', 'abc')] }))).toEqual([])
  })

  test('a red before the line, then a land again in the same turn, was acted on', () => {
    const open = [span('agent', '10:00:00', '12:00:00'), span('merge_line', '10:30:00', '10:50:00')]
    expect(lostOf(open, facts({ runs: [run('10:00:00', '10:10:00', true)] }))).toEqual([])
  })

  test('a red the change merged past before its agent acted was not waiting for it', () => {
    const inLine = [span('merge_line', '10:00:00', '11:00:00'), span('merge_window', '11:00:00', '11:12:00')]
    const landed = { ...held('11:00:00', '11:12:00', 'rebased'), red: false }
    const red = run('10:20:00', '10:30:00', true, 'stacked')
    const after = span('agent', '11:13:00', '11:15:00')
    expect(lostOf([...inLine, after], facts({ runs: [red, landed] }))).toEqual([])
    // a turn before the merge did hear it: the wait up to it still counts
    const before = span('agent', '10:45:00', '10:50:00')
    expect(lostSeconds(lostOf([...inLine, before], facts({ runs: [red, landed] })))).toEqual({ known_red: 15 * 60 })
  })

  test('on one commit only the same step or the same failed test is a repeat', () => {
    const step = (from: string, to: string, what: string, over: Partial<LostRun> = {}): LostRun => ({
      ...run(from, to, true),
      cause: null,
      step: true,
      what,
      ...over,
    })
    const same = (runs: LostRun[]) => lostSeconds(lostOf([], facts({ runs }))).same_red
    const lint = step('10:00:00', '10:01:00', 'step:lint')
    expect(same([lint, step('10:02:00', '10:05:00', 'step:e2e')])).toBeUndefined()
    expect(same([lint, step('10:02:00', '10:03:00', 'step:lint')])).toBe(60)
    const unit = step('10:00:00', '10:01:00', 'step:unit', { failed: ['a x'] })
    expect(same([unit, step('10:02:00', '10:03:00', 'step:e2e', { failed: ['a x'] })])).toBe(60)
    // the confirming run of a red off the mini, then a real repeat on the mini
    const away = step('10:00:00', '10:01:00', 'step:unit', { host: 'vps' })
    const confirm = step('10:02:00', '10:03:00', 'step:unit')
    expect(same([away, confirm])).toBeUndefined()
    expect(same([away, confirm, step('10:04:00', '10:05:00', 'step:unit')])).toBe(60)
  })

  test('two windows that only waited for CI are not the same red', () => {
    const waits = [held('10:00:00', '10:10:00', 'one'), held('10:20:00', '10:30:00', 'two')]
    const runs = waits.map((window) => ({ ...window, cause: 'ci-wait' }))
    expect(lostSeconds(lostOf([], facts({ runs }))).same_red).toBeUndefined()
  })

  test('a window that only waited for CI is not the same red', () => {
    const waited = { ...held('10:20:00', '10:30:00', 'fixed'), cause: 'ci-wait' }
    expect(
      lostSeconds(lostOf([], facts({ runs: [run('10:00:00', '10:10:00', true), waited] }))).same_red,
    ).toBeUndefined()
  })

  test('a turn that starts before the window returns ends the wait, and a new head is its own red, not the same one', () => {
    const heard = [
      span('agent', '11:00:00', '11:20:00'),
      span('merge_line', '11:10:00', '11:40:00'),
      span('agent', '11:30:00', '12:00:00'),
    ]
    const runs = [run('11:20:00', '11:28:00', true), run('11:31:00', '11:39:00', true, 'fixed')]
    expect(lostSeconds(lostOf(heard, facts({ runs })))).toEqual({ known_red: 180 })
  })
})

describe('usualOf', () => {
  test('the median of each change and of each kind where it occurred; none under three changes', () => {
    expect(usualOf([{ agent: 600 }, { agent: 1200 }])).toEqual({ changes: 2, minutes: null, kinds: {} })
    expect(usualOf([{ agent: 600, ci: 60 }, { agent: 1200 }, { agent: 900, ci: 180 }])).toEqual({
      changes: 3,
      minutes: 18,
      kinds: { agent: 900, ci: 120 },
    })
  })
})

describe('splitOf', () => {
  test('each minute goes to one kind, the wait for a start first', () => {
    const split = splitOf(
      [
        span('wait_start', '10:00:00', '10:05:00'),
        span('agent', '10:00:00', '10:30:00'),
        span('check', '10:10:00', '10:20:00'),
        span('owner', '10:15:00', '10:25:00'),
        span('watch', '10:30:00', '10:40:00'),
      ],
      t('11:00:00'),
    )
    expect(split).toEqual({ wait_start: 300, owner: 600, check: 300, agent: 600 })
  })

  test('a slot wait inside a held merge window stays a wait', () => {
    const split = splitOf(
      [span('merge_window', '11:00:00', '11:30:00'), span('slot_wait', '11:05:00', '11:15:00')],
      t('12:00:00'),
    )
    expect(split).toEqual({ slot_wait: 600, merge_window: 1200 })
  })
})
