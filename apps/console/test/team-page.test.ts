import { expect, test } from 'bun:test'
import { TeamModel } from '@software-factory/contract'
import { teamRows } from '../src/lib/team-page.ts'

/** `factory read team` of 8 December 2026, its two shift lines as the members wrote them. */
const read = TeamModel.parse({
  at: '2026-12-08T16:02:39.234Z',
  cap: 12,
  members: [
    {
      member: 'queue-manager',
      state: 'warm',
      pause: null,
      lastLine: {
        at: '2026-12-08T04:37:45.453Z',
        shift: '24',
        endState: 'nothing',
        line: 'Queue Manager - stale waits 30 to 30 - oldest: weatherorb drain x25 since 22 Nov, no setter, waits on the owner - runs dry first: email-gateway, 0 d (1.7 h ready) - burst: 3 basalt-ui Issues distinct (5693 red master fix in work; 5697, 5698 held by its red line); none cancelled',
        issues: ['issue_5693', 'issue_5697', 'issue_5698'],
      },
      shiftsToday: 12,
      capHitAt: '2026-12-08T04:37:23.777Z',
      wakesToday: {
        queued: 40,
        folded: 0,
        capped: 35,
      },
      idle: {
        shifts: 25,
        nothing: 15,
        share: 0.6,
        tooLoose: true,
      },
      referrals: [],
      acts: {
        total: 7,
        reversed: [],
      },
      figure: {
        kind: 'stale_waits',
        count: 30,
        queueRead: true,
      },
      listDollars: {
        today: 4.89,
        week: 8.2,
      },
    },
    {
      member: 'basalt-maintainer',
      state: 'parked',
      pause: {
        by: 'budget',
        at: '2026-12-08T10:11:00.286Z',
        reason: 'weekly budget spent: 10.44 of 10 list dollars; parked until 2026-12-14 00:00',
      },
      lastLine: {
        at: '2026-12-08T10:00:20.861Z',
        shift: '11',
        endState: 'acted',
        line: 'Basalt Maintainer - untagged waivers 73 to 100 - release lag: basalt-ui, 0 d (software-factory 5810 waits, 5801); basalt-server, 0 d - consumer asks: 45% of library dollars - next: release 5801, waits on 5792-5795 5798; argo adopts 5867, waits on 5864',
        issues: [],
      },
      shiftsToday: 4,
      capHitAt: null,
      wakesToday: {
        queued: 71,
        folded: 0,
        capped: 0,
      },
      idle: {
        shifts: 11,
        nothing: 1,
        share: 0.09090909090909091,
        tooLoose: false,
      },
      referrals: [],
      acts: {
        total: 12,
        reversed: [],
      },
      figure: {
        kind: 'basalt_drift',
        at: '2026-12-08T15:58:48.121Z',
        libraries: [
          {
            library: 'basalt-server',
            npm: '1.11.0',
            tag: 'basalt-server@1.11.0',
            commitsPast: 3,
            fragments: 56,
            lagDays: 0,
          },
          {
            library: 'basalt-ui',
            npm: '3.20.0',
            tag: 'v3.20.0',
            commitsPast: 2,
            fragments: 2,
            lagDays: 0,
          },
        ],
        waiversWithoutUpstream: 88,
      },
      listDollars: {
        today: 4.4,
        week: 10.44,
      },
    },
  ],
})

const NOW = Date.parse(read.at)

const [queueManager, maintainer] = read.members
if (!queueManager?.lastLine || !maintainer) throw new Error('the read holds two members with a line')

test('one row per member, the line after the name with its parts set apart', () => {
  const rows = teamRows(read, NOW)
  expect(rows.map((row) => row.name)).toEqual(['Queue Manager', 'Basalt Maintainer'])
  expect(rows[0]?.line.startsWith('stale waits 30 to 30 · oldest: ')).toBe(true)
  expect(rows[1]?.line).toContain(' · release lag: basalt-ui, 0 d')
})

test('the lamp is lit only for a live shift', () => {
  expect(teamRows(read, NOW).map((row) => row.live)).toEqual([false, false])
  expect(teamRows({ ...read, members: [{ ...queueManager, state: 'in_shift' }] }, NOW)[0]).toMatchObject({
    live: true,
    state: 'In shift',
  })
})

test('a shift that ended nothing is grey, one that acted is not', () => {
  expect(teamRows(read, NOW).map((row) => row.quiet)).toEqual([true, false])
})

test('the budget is said only past 80 % of the week', () => {
  const week = (dollars: number | null) =>
    teamRows({ ...read, members: [{ ...maintainer, listDollars: { today: 0, week: dollars } }] }, NOW)[0]?.budget
  expect(week(24)).toBeNull()
  expect(week(null)).toBeNull()
  expect(week(25.5)).toBe('85 % of budget')
  expect(week(31.2)).toBe('104 % of budget')
  expect(teamRows(read, NOW)[1]).toMatchObject({ state: 'Parked' })
})

test('a member with no shift says so, in grey', () => {
  expect(teamRows({ ...read, members: [{ ...queueManager, state: null, lastLine: null }] }, NOW)[0]).toMatchObject({
    line: 'No shift line yet',
    quiet: true,
    state: null,
  })
})

test('each line says when its shift ended', () => {
  expect(teamRows(read, NOW).map((row) => row.ended)).toEqual(['ended 11 h ago', 'ended 6 h ago'])
})
