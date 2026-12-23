import { describe, expect, test } from 'bun:test'
import {
  QUIET_LEAD_IN_MS,
  type QuietWindow,
  quietLeadRefusal,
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
