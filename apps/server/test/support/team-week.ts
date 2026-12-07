import { ALL, END_STATES, type TeamEvent } from '../../src/domains/team/record.ts'
import { key } from '../../src/kernel/keys.ts'

export const MEMBERS = ['queue-manager', 'basalt-maintainer', 'throughput-engineer']
export const WEEK_START = new Date('2026-11-30T06:00:00Z')
export const NOW = new Date('2026-12-06T20:00:00Z')
/** The item at an index; a test that reads past a list fails here, not later. */
export function pick<T>(list: readonly T[], index: number): T {
  const item = list[index]
  if (item === undefined) throw new Error(`no item at ${index}`)
  return item
}
export const hours = (from: Date, n: number) => new Date(from.getTime() + n * 3_600_000)

/** A week of the record: 40 shifts (a start and a closing line each), 6 referrals, 2 pauses, and wakes on its last day. */
export function seededWeek(): TeamEvent[] {
  const events: TeamEvent[] = []
  for (let n = 0; n < 40; n++) {
    const member = pick(MEMBERS, n % MEMBERS.length)
    const at = hours(WEEK_START, n * 4)
    events.push({ key: key('shift', n, 'started'), member, at, kind: 'shift_started', payload: { shift: `s${n}` } })
    events.push({
      key: key('shift', n, 'logged'),
      member,
      at: hours(at, 1),
      kind: 'shift_logged',
      payload: {
        shift: `s${n}`,
        endState: pick(END_STATES, n % END_STATES.length),
        line: `line ${n}`,
        issues: n % 2 ? [`issue_${n}`] : [],
      },
    })
  }
  for (let n = 0; n < 6; n++) {
    events.push({
      key: key('referral', n),
      member: pick(MEMBERS, n % 3),
      at: hours(WEEK_START, n * 10 + 1),
      kind: 'referred',
      payload: {
        to: pick(MEMBERS, (n + 1) % 3),
        about: `issue_${n}`,
        ask: 'amend',
        by: hours(WEEK_START, n * 10 + 60).toISOString(),
      },
    })
  }
  events.push(
    {
      key: key('pause', 1),
      member: 'planner',
      at: hours(WEEK_START, 20),
      kind: 'paused',
      payload: { target: 'queue-manager', reason: 'noisy', by: 'owner' },
    },
    {
      key: key('pause', 2),
      member: 'planner',
      at: hours(WEEK_START, 70),
      kind: 'paused',
      payload: { target: ALL, reason: 'stop', by: 'owner' },
    },
  )
  const today = new Date('2026-12-06T08:00:00Z')
  for (let n = 0; n < 3; n++) {
    events.push({
      key: key('wake', n),
      member: 'queue-manager',
      at: hours(today, n),
      kind: 'wake_queued',
      payload: { reason: 'referral' },
    })
  }
  events.push({
    key: key('wake', 'folded'),
    member: 'queue-manager',
    at: hours(today, 4),
    kind: 'wake_folded',
    payload: { reason: 'shift running' },
  })
  events.push({
    key: key('wake', 'capped'),
    member: 'basalt-maintainer',
    at: hours(today, 5),
    kind: 'wake_capped',
    payload: { reason: 'cap' },
  })
  return events
}
