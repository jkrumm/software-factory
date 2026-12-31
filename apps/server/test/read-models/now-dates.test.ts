import { expect, test } from 'bun:test'
import { type DateFacts, datesOf } from '../../src/read/now-dates.ts'

const NOW = new Date('2026-12-26T08:30:00Z')
const HOUR = 3_600_000
const ahead = (hours: number) => new Date(NOW.getTime() + hours * HOUR)
const iso = (hours: number) => ahead(hours).toISOString()

const account = (id: string, weekly: number | null = null) => ({
  id,
  enabled: true,
  weeklyResetsAt: weekly === null ? null : iso(weekly),
})

const offer = (used: string[], patch: Record<string, unknown> = {}) => ({
  id: 'free',
  kind: 'reset' as const,
  to: iso(1),
  accounts: 'all' as const,
  used,
  ...patch,
})

const accounts = (offers: ReturnType<typeof offer>[], rows = [account('iu'), account('me2')]) =>
  ({ accounts: rows, offers }) as unknown as DateFacts['accounts']

const facts = (patch: Partial<DateFacts> = {}): DateFacts => ({
  now: NOW,
  aheadMs: 24 * HOUR,
  zone: 'UTC',
  accounts: null,
  github: [],
  gates: [],
  dated: [],
  ...patch,
})

test('nothing stored, no date', () => {
  expect(datesOf(facts())).toEqual([])
})

test('a free reset is a date only while an account has not used it', () => {
  expect(datesOf(facts({ accounts: accounts([offer(['iu'])]) }))).toMatchObject([
    { kind: 'reset_offer', needsHim: true, at: iso(1) },
  ])
  expect(datesOf(facts({ accounts: accounts([offer(['iu', 'me2'])]) }))).toEqual([])
  expect(datesOf(facts({ accounts: accounts([offer(['iu'], { accounts: 1 })]) }))).toEqual([])
})

test('the end of a drain of the whole queue is a date ahead', () => {
  expect(datesOf(facts({ drainEnd: ahead(5) }))).toEqual([
    { at: iso(5), kind: 'drain_end', words: 'new work starts again', needsHim: false, target: '/limits' },
  ])
  expect(datesOf(facts({ drainEnd: ahead(30) }))).toEqual([])
  expect(datesOf(facts({ drainEnd: null }))).toEqual([])
})

test("GitHub's next hour is a date only while its reads are used up", () => {
  const hour = (used: number) => ({ resetAt: iso(0.5), used, limit: 5000, calls: [] })
  expect(datesOf(facts({ github: [hour(4999)] }))).toEqual([])
  expect(datesOf(facts({ github: [hour(5000)] }))).toMatchObject([{ kind: 'github', words: 'GitHub reads again' }])
})

test('the soonest eight of nine, none past and none beyond the window', () => {
  const gates = [-0.02, 9, 8, 7, 6, 5, 4, 3, 2, 1, 30].map((hours) => ({ due: ahead(hours) }))
  const dates = datesOf(facts({ gates }))
  expect(dates).toHaveLength(8)
  expect(dates.map((date) => date.at)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(iso))
})

test("an account's reset, a dated wait of today and not of tomorrow", () => {
  const dated = (hours: number, his: boolean) => ({
    ref: 'issue_7',
    project: 'argo',
    title: 'Finances stays archived',
    date: iso(hours),
    his,
    by: 'issue_7',
    of: 'date' as const,
  })
  expect(
    datesOf(facts({ accounts: accounts([], [account('me2', 2)]), dated: [dated(4, false), dated(23, true)] })),
  ).toEqual([
    {
      at: iso(2),
      kind: 'account_reset',
      words: 'me2 starts a new week',
      needsHim: false,
      target: '/limits/subscriptions',
    },
    { at: iso(4), kind: 'dated', words: 'Finances stays archived', needsHim: false, target: '/issues/7' },
  ])
})

test('a plan starts and a measurement ends are named; any other dated wait is not', () => {
  const wait = (title: string, of: DateFacts['dated'][number]['of']) => ({
    ref: `row:argo:${title}`,
    project: 'argo',
    title,
    date: iso(2),
    his: false,
    by: `row:argo:${title}`,
    of,
  })
  expect(
    datesOf(
      facts({ dated: [wait('build', 'plan_start'), wait('read', 'measurement_end'), wait('other', 'date')] }),
    ).map((date) => [date.kind, date.words, date.target]),
  ).toEqual([
    ['plan_start', 'build', '/projects/argo/plan'],
    ['dated', 'other', '/projects/argo/plan'],
    ['measurement_end', 'read', '/projects/argo/plan'],
  ])
})

test("an owner gate's default is one date, and the Issues behind one root share theirs", () => {
  const wait = (ref: string, by: string, hours: number, his: boolean) => ({
    ref,
    by,
    project: 'argo',
    title: ref,
    of: 'date' as const,
    date: iso(hours),
    his,
  })
  const dates = datesOf(
    facts({
      gates: [{ due: ahead(3) }],
      dated: [
        wait('issue_1', 'issue_1', 3, true),
        wait('issue_2', 'issue_1', 3, true),
        wait('issue_4', 'issue_3', 5, false),
        wait('issue_3', 'issue_3', 5, false),
        wait('issue_5', 'issue_3', 5, false),
      ],
    }),
  )
  expect(dates.map((date) => [date.kind, date.words])).toEqual([
    ['gate', 'your default is taken'],
    ['dated', 'issue_3'],
  ])
})
