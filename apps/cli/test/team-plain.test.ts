import { whenWords } from '@software-factory/contract'
import { expect, test } from 'bun:test'
import type { TeamMemberView } from '@software-factory/contract'
import { teamPlain } from '../src/plain-forms.ts'

const member: TeamMemberView = {
  member: 'queue-manager',
  state: 'warm',
  pause: null,
  lastLine: { at: '2026-12-06T10:00:00Z', shift: 's1', endState: 'acted', line: 'folded 3\nissues', issues: [] },
  shiftsToday: 3,
  capHitAt: null,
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
  const waited = teamPlain({
    at: '2026-12-06T12:00:00Z',
    cap: 12,
    members: [{ ...member, figure: { kind: 'step_waits', minutes: 900, before: 400 } }],
  })
  expect(waited).toContain('\tstep wait on the mini 24 h 900 min (before 400)\t')
  const landed = teamPlain({
    at: '2026-12-06T12:00:00Z',
    cap: 12,
    members: [
      {
        ...member,
        figure: {
          kind: 'step_waits',
          minutes: 900,
          before: 400,
          landing: { ciMinutesPerChange: 12, redMinutes: 30, before: { ciMinutesPerChange: null, redMinutes: 0 } },
        },
      },
    ],
  })
  expect(landed).toContain('\tCI min per landed change 24 h 12 (before none); default branch red 30 min (before 0)\t')
  const capped = teamPlain({
    at: '2026-12-06T12:00:00Z',
    cap: 12,
    members: [{ ...member, shiftsToday: 12, capHitAt: '2026-12-06T04:37:10.000Z' }],
  })
  expect(capped).toContain(`\tshifts 12/12 (hit ${whenWords('2026-12-06T04:37:10.000Z')})\t`)
})
