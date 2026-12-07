import { expect, test } from 'bun:test'
import type { TeamMemberView } from '@software-factory/contract'
import { teamPlain } from '../src/plain-forms.ts'

const member: TeamMemberView = {
  member: 'queue-manager',
  state: 'warm',
  pause: null,
  lastLine: { at: '2026-12-06T10:00:00Z', shift: 's1', endState: 'acted', line: 'folded 3\nissues', issues: [] },
  shiftsToday: 3,
  wakesToday: { queued: 2, folded: 1, capped: 0 },
  idle: { shifts: 4, nothing: 3, share: 0.75, tooLoose: true },
  referrals: [],
  acts: { total: 5, reversed: [] },
  figure: { kind: 'stale_waits', count: 28, queueRead: true },
  listDollars: { today: null, week: null },
}

test('one line per member', () => {
  const lines = teamPlain({
    at: '2026-12-06T12:00:00Z',
    cap: 12,
    members: [member, { ...member, member: 'basalt-maintainer', state: null, figure: null, lastLine: null }],
  }).split('\n')
  expect(lines).toHaveLength(2)
  expect(lines[0]?.split('\t')).toEqual([
    'queue-manager',
    'warm',
    'stale waits 28',
    'shifts 3/12',
    'wakes 3 (1 folded, 0 capped)',
    'nothing 3/4 (over half)',
    'referrals 0 (0 overdue)',
    'reversed 0/5',
    'list $- this week, $- today',
    'acted: folded 3 issues',
  ])
  expect(lines[1]).toContain('no shift yet\tfigure -')
})
