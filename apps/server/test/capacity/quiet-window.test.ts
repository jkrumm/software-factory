import { describe, expect, test } from 'bun:test'
import {
  QUIET_LEAD_IN_MS,
  type QuietObservation,
  type QuietWindow,
  quietLeadRefusal,
  quietNext,
  quietPhase,
  quietStepRefusal,
} from '../../src/domains/capacity/quiet-window.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const start = new Date('2026-12-27T01:00:00Z')
const window: QuietWindow = {
  project: 'lab',
  startsAt: start,
  endsAt: new Date('2026-12-27T05:00:00Z'),
  setAt: new Date('2026-12-26T12:00:00Z'),
  setBy: 'owner',
  reason: null,
  openedAt: null,
  quietSince: null,
  ranAt: null,
  idleSince: null,
  endedAt: null,
}
const at = (offsetMs: number): Date => new Date(start.getTime() + offsetMs)
const one = 'issue_1' as IssueId
const two = 'issue_2' as IssueId

describe('quiet window', () => {
  test('closes for the lead-in, opens at the start and holds nothing at the end', () => {
    expect(quietPhase(window, at(-QUIET_LEAD_IN_MS - 1))).toBeNull()
    expect(quietPhase(window, at(-QUIET_LEAD_IN_MS))).toBe('closing')
    expect(quietPhase(window, at(0))).toBe('open')
    expect(quietPhase(window, window.endsAt)).toBeNull()
    expect(quietPhase(null, at(0))).toBeNull()
  })

  test('before the start nothing is let in, the named project neither', () => {
    expect(quietStepRefusal(window, at(-1), 'lab')).not.toBeNull()
    expect(quietLeadRefusal(window, at(-1), { issue: one, project: 'lab', holders: [] })).not.toBeNull()
  })

  test('in the window only the named project takes a step', () => {
    expect(quietStepRefusal(window, at(1), 'lab')).toBeNull()
    expect(quietStepRefusal(window, at(1), 'app')).not.toBeNull()
    expect(quietStepRefusal(window, at(1), undefined)).not.toBeNull()
  })

  test('in the window the named project runs one lead: its oldest claim', () => {
    const lead = (issue: IssueId, holders: IssueId[], project = 'lab') =>
      quietLeadRefusal(window, at(1), { issue, project, holders })
    expect(lead(one, [])).toBeNull()
    expect(lead(one, [one, two])).toBeNull()
    expect(lead(two, [one, two])).not.toBeNull()
    expect(lead(two, [one])).not.toBeNull()
    expect(lead(one, [], 'app')).not.toBeNull()
  })
})

const calm: QuietObservation = { otherTurn: false, otherSlot: false, load: 3, ownRunning: false }
const busy: QuietObservation = { ...calm, otherTurn: true }
const minute = 60_000

/** One look a minute from `from` to `to` (minutes from the start). */
const watch = (from: number, to: number, seen: (m: number) => QuietObservation, set = window): QuietWindow => {
  let next = set
  for (let m = from; m <= to; m++) next = quietNext(next, at(m * minute), seen(m))
  return next
}

describe('quiet window watched', () => {
  test('a host quiet after 3 minutes opens it early, and it ends the same length later', () => {
    const next = watch(-30, -26, (m) => (m < -28 ? busy : calm))
    expect(next.openedAt).toEqual(at(-26 * minute))
    expect(next.endsAt).toEqual(at((-26 + 240) * minute))
    expect(quietPhase(next, at(-26 * minute))).toBe('open')
  })

  test('a host that is not quiet waits for the set start', () => {
    for (const seen of [busy, { ...calm, otherSlot: true }, { ...calm, load: 6 }, { ...calm, load: null }]) {
      const next = watch(-30, -1, () => seen)
      expect(next.openedAt).toBeNull()
      expect(quietPhase(next, at(-1))).toBe('closing')
      expect(quietPhase(next, at(0))).toBe('open')
    }
  })

  test('a project that finished ends it after 5 idle minutes', () => {
    const run = (m: number): QuietObservation => ({ ...calm, ownRunning: m < 10 })
    expect(watch(0, 14, run).endedAt).toBeNull()
    const ended = watch(0, 15, run)
    expect(ended.endedAt).toEqual(at(15 * minute))
    expect(quietPhase(ended, at(16 * minute))).toBeNull()
  })

  test('a project that never started keeps it to its end', () => {
    const next = watch(0, 239, () => calm)
    expect(next.endedAt).toBeNull()
    expect(quietPhase(next, at(239 * minute))).toBe('open')
  })
})
