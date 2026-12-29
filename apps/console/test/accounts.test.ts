import { describe, expect, test } from 'bun:test'
import type { AccountHealthRow, AccountMode, AccountsView } from '@software-factory/contract'
import {
  defaultHoldModel,
  EXPIRIES,
  intentBody,
  ledgerBars,
  limitsOf,
  loginAlerts,
  loginLines,
  loginMark,
  machineNotes,
  modeLabel,
  modeUntil,
  reachLines,
} from '../src/lib/accounts.ts'
import { answer, chartPoints, doneWithoutYou, offerLines, subscriptionRows } from '../src/lib/subscriptions.ts'

const NOW = new Date('2026-11-19T12:00:00Z')
const mode = (patch: Partial<AccountMode> = {}): AccountMode => ({
  kind: 'normal',
  for: null,
  until: null,
  until_at: null,
  why: null,
  source: 'registry',
  set_at: null,
  set_on: null,
  expired: false,
  ...patch,
})

describe('modes', () => {
  test('are named by intent', () => {
    expect(modeLabel(mode({ kind: 'drain' }))).toBe('Fill first')
    expect(modeLabel(mode({ kind: 'reserve', for: 'fable' }))).toBe('Holds fable')
    expect(modeLabel(mode({ kind: 'paused' }))).toBe('Paused')
  })
  test('end in words', () => {
    expect(modeUntil({ until: 'reset', until_at: null }, NOW)).toBe('until the reset')
    expect(modeUntil({ until: 'reset', until_at: '2026-11-22T18:00:00Z' }, NOW)).toMatch(
      /^until the reset, Sun \d\d:\d\d$/,
    )
    expect(modeUntil({ until: null, until_at: null }, NOW)).toBe('until cleared')
    expect(modeUntil({ until: 'x', until_at: '2026-11-19T15:00:00Z' }, NOW)).toMatch(/^until \d\d:\d\d$/)
  })
})

describe('limits and the ledger', () => {
  test('read the open limit records defensively', () => {
    const rows = limitsOf({
      limits: [
        { kind: 'session', percent: 22.4, resets_at: '2026-11-19T16:10:00Z' },
        { kind: 'weekly_all', percent: 120, resets_at: null },
        { kind: 'weekly_scoped', model: 'fable', percent: null },
        { kind: 'unknown' },
      ],
    })
    expect(rows.map((r) => [r.label, r.percent])).toEqual([
      ['5 h', 22],
      ['This week', 100],
      ['fable this week', null],
    ])
  })
  test('the ledger is the last eight resets, oldest first', () => {
    const resets = Array.from({ length: 10 }, (_, i) => ({
      at: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
      weekly: i === 9 ? null : 90 + i / 10,
      scoped: null,
      modes: [],
      rule: null,
      closed_hours: 0,
      manual: false,
    }))
    const bars = ledgerBars({ resets: [...resets].reverse() })
    expect(bars).toHaveLength(8)
    expect(bars[0]?.at).toBe(resets[2]?.at)
    expect(bars.at(-1)?.weekly).toBeNull()
  })
})

describe('the intents', () => {
  test('Fill first is a drain to the reset, with no other choice', () => {
    expect(EXPIRIES['fill-first']).toHaveLength(1)
    expect(intentBody('fill-first', EXPIRIES['fill-first'][0], NOW, '')).toEqual({
      mode: 'drain',
      why: 'set in the Console',
      until: 'reset',
    })
  })
  test('Pause defaults to 4 h and can last until cleared (no until)', () => {
    expect(intentBody('pause', EXPIRIES.pause[0], NOW, '')).toEqual({
      mode: 'paused',
      why: 'set in the Console',
      until: '2026-11-19T16:00:00.000Z',
    })
    const cleared = EXPIRIES.pause.find((c) => c.key === 'cleared')
    if (!cleared) throw new Error('Pause has no until-cleared choice')
    expect(intentBody('pause', cleared, NOW, '')).toEqual({ mode: 'paused', why: 'set in the Console' })
  })
  test('Hold for a model needs the model', () => {
    expect(intentBody('hold-for-a-model', EXPIRIES['hold-for-a-model'][0], NOW, '  ')).toBeNull()
    expect(intentBody('hold-for-a-model', EXPIRIES['hold-for-a-model'][0], NOW, ' fable ')).toMatchObject({
      mode: 'reserve',
      for: 'fable',
      until: 'reset',
    })
    expect(defaultHoldModel({ mode: mode(), reserve: null })).toBe('fable')
  })
})

describe('the logins of an account', () => {
  const row = (patch: Partial<AccountHealthRow>): AccountHealthRow => ({
    machine: 'mini',
    id: 'me',
    check: 'login',
    state: 'ok',
    detail: '20 d left',
    fix: null,
    ...patch,
  })
  const view = (rows: AccountHealthRow[]): Pick<AccountsView, 'health' | 'machine'> => ({
    machine: 'mini',
    health: { at: '2026-11-19T11:50:00Z', rows },
  })
  // the owner's state on 2026-11-22: the mini login ends in 6.9 d, the MacBook has had no quota sample for 7 h
  const rows = [
    row({
      machine: 'macbook',
      id: 'me2',
      check: 'quota',
      state: 'warn',
      detail: 'no quota sample for 7 h (token rejected?)',
    }),
    row({ machine: 'macbook', id: 'me2', detail: '9 d left', ends_at: '2026-11-28T12:00:00.000Z', days_left: 9 }),
    row({
      id: 'me',
      state: 'warn',
      detail: 'login ends in 6.9 d',
      fix: 'claude-relogin me --machine mini',
      ends_at: '2026-11-26T09:00:00.000Z',
      days_left: 6.9,
    }),
    row({ id: 'me', machine: 'macbook', detail: '11 d left', ends_at: '2026-11-30T12:00:00.000Z', days_left: 11 }),
  ]

  test('one line per machine with the date and the days left, toned by the package grade, this machine first', () => {
    const lines = loginLines(view(rows), 'me', NOW)
    expect(lines.map((l) => [l.machine, l.label, l.state, l.tone])).toEqual([
      ['mini', 'Login', 'warn', 'warn'],
      ['macbook', 'Login', 'ok', 'good'],
    ])
    expect(lines[0]?.words).toMatch(/^Ends (Thu 26 Nov|Fri 27 Nov)(?: 2026)? · 6\.9 d left$/)
    // the days follow the clock, not the figure stored at the read
    const later = loginLines(view(rows), 'me', new Date('2026-11-22T09:00:00Z'))
    expect(later[0]?.words).toMatch(/· 4 d left$/)
    expect(lines[1]?.words).toMatch(/^Valid until \w{3} \d+ Nov · 11 d left$/)
  })

  test('a rejected-token quota row shows beside the login, in the package words', () => {
    const lines = loginLines(view(rows), 'me2', NOW)
    expect(lines.map((l) => [l.label, l.state, l.words])).toEqual([
      ['Login', 'ok', expect.stringMatching(/^Valid until .* · 9 d left$/)],
      ['Quota', 'warn', 'No quota sample for 7 h (token rejected?)'],
    ])
  })

  test('a login past its end says expired; a row with no date shows the package detail', () => {
    const gone = loginLines(
      view([row({ state: 'fail', detail: 'login expired', ends_at: '2026-11-18T00:00:00.000Z', days_left: -1.5 })]),
      'me',
      NOW,
    )
    expect(gone[0]).toMatchObject({ state: 'fail', tone: 'bad' })
    expect(gone[0]?.words).toMatch(/^Expired /)
    expect(loginLines(view([row({ state: 'fail', detail: 'logged out' })]), 'me', NOW)[0]?.words).toBe('Logged out')
  })

  test('the strip shows only warn and fail, and marks the worst', () => {
    expect(loginAlerts(view(rows), 'me', NOW).map((l) => l.machine)).toEqual(['mini'])
    expect(loginAlerts(view(rows), 'me2', NOW).map((l) => l.label)).toEqual(['Quota'])
    expect(loginAlerts(view([row({})]), 'me', NOW)).toEqual([])
    const both = loginAlerts(
      view([row({ state: 'warn', detail: 'x' }), row({ check: 'quota', state: 'fail', detail: 'y' })]),
      'me',
      NOW,
    )
    expect(loginMark(both)).toEqual({ label: 'Quota', tone: 'bad' })
    expect(loginMark([])).toBeNull()
  })

  test('no health read yet shows nothing', () => {
    expect(loginLines({ machine: 'mini', health: null }, 'me', NOW)).toEqual([])
    expect(machineNotes({ machine: 'mini', health: null }, NOW)).toEqual([])
  })

  const away = row({
    machine: 'macbook',
    id: '-',
    check: 'reach',
    state: 'fail',
    detail: 'unreachable; ssh failed 22 runs since 2026-11-19T10:28Z',
    since: '2026-11-19T10:28:00.000Z',
  })

  test('a peer away is a grey sentence with no machine words, which stay in the sheet', () => {
    const [note] = machineNotes(view([...rows, away]), NOW)
    expect(note?.tone).toBe('neutral')
    expect(note?.words).toMatch(/^The MacBook is away since \d\d:\d\d, its last reading counts until then\.$/)
    expect(reachLines(view([away]))[0]).toMatchObject({ machine: 'macbook', label: 'Reach', words: away.detail })
  })

  test('a peer that answered by its second path says nothing', () => {
    expect(machineNotes(view([{ ...away, state: 'warn' }]), NOW)).toEqual([])
  })

  test('this machine failing to read its own accounts is red', () => {
    const own = row({ machine: 'mini', id: '-', check: 'reach', state: 'fail', detail: 'unreachable' })
    expect(machineNotes(view([own]), NOW)).toEqual([
      { key: 'mini/reach', tone: 'bad', words: 'The mini cannot read its own accounts, so these figures are old.' },
    ])
  })
})

describe('subscriptions', () => {
  const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString()
  const account = (id: string, percent: number | null, patch: Partial<AccountsView['accounts'][number]> = {}) =>
    ({
      id,
      plan: 'max',
      units: { session: 1, weekly: 1 },
      enabled: true,
      auth_ok: true,
      fresh: true,
      mode: mode(),
      closed: null,
      leads: [],
      limits: percent === null ? [] : [{ kind: 'weekly_all', percent, resets_at: at(48), age_s: 60 }],
      ...patch,
    }) as unknown as AccountsView['accounts'][number]
  const ahead = (
    id: string,
    used: number,
    unused: number,
    patch: { reset?: string; full_at?: string | null } = {},
  ) => ({ id, units: 1, used, unused, reset: at(48), full_at: null, ...patch })
  const view = (
    accounts: AccountsView['accounts'],
    pool: Partial<NonNullable<AccountsView['pool']>> | null,
    patch: Partial<AccountsView> = {},
  ): AccountsView =>
    ({
      at: NOW.toISOString(),
      machine: 'mini',
      health: null,
      pool_reason: null,
      accounts,
      pool:
        pool === null
          ? null
          : {
              units: accounts.length,
              accounts: accounts.length,
              left_now: 1,
              past: [{ at: NOW.toISOString(), left: 1 }],
              changes: [],
              each: [],
              days: [],
              expiring: [{ at: at(20) }, { at: at(48) }, { at: at(216) }],
              runs_out: { usual: null, busy: null },
              ...pool,
            },
      ...patch,
    }) as unknown as AccountsView
  const words = (v: AccountsView) => Object.fromEntries(subscriptionRows(v, NOW).map((r) => [r.id, r.words]))

  test('each word', () => {
    const rows = [
      account('fine', 90),
      account('unused', 20),
      account('full', 100),
      account('dead', 40, { fresh: false }),
      account('unread', null),
      account('paused', 10, { mode: mode({ kind: 'paused' }) }),
    ]
    const each = [ahead('fine', 90, 4), ahead('unused', 20, 43), ahead('full', 100, 0, { full_at: at(0) })]
    expect(words(view(rows, { each }))).toEqual({
      fine: 'Enough',
      unused: '43 % goes unused',
      full: 'Full and others have room',
      dead: 'No reading',
      unread: 'No reading',
      paused: 'Paused',
    })
    const short = view(rows, { each, runs_out: { usual: at(5), busy: at(2) } })
    expect(words(short).full).toBe('Short')
    const dead = subscriptionRows(view(rows, { each }), NOW).find((r) => r.id === 'dead')
    expect(dead).toMatchObject({ used: 40, ahead: null, even: null, readAt: at(-1 / 60) })
  })

  test('all closed at once', () => {
    const rows = [account('a', 100), account('b', 100)]
    const each = [ahead('a', 100, 0, { full_at: at(0) }), ahead('b', 100, 0, { full_at: at(0), reset: at(20) })]
    const v = view(rows, { left_now: 0, each, runs_out: { usual: at(0), busy: at(0) } })
    expect(answer(v, NOW).head).toMatch(/^All 2 are full until \w+ \d\d:\d\d\.$/)
  })

  const unused = 'About 38\u00a0% of this week goes unused at your usual pace.'

  test('a run out in three days says from when to when, over what goes unused', () => {
    const run = { usual: at(72), busy: at(60) }
    const said = answer(view([account('a', 50)], { each: [ahead('a', 50, 38)], runs_out: run }), NOW)
    expect(said.head).toMatch(/^Full from \w+ \d\d:\d\d to \w+ \d+ \w+ \d\d:\d\d\.$/)
    expect(said.under).toBe(unused)
    const none = answer(view([account('a', 50)], { each: [ahead('a', 50, 9)], runs_out: run }), NOW)
    expect(none.under).toBeNull()
  })

  test('a run out in three weeks is enough until a day, with no hour', () => {
    const run = { usual: at(21 * 24), busy: at(19 * 24) }
    const said = answer(view([account('a', 50)], { each: [ahead('a', 50, 38)], runs_out: run }), NOW)
    expect(said).toEqual({ head: 'Enough until about 10 December', under: unused })
    const none = answer(view([account('a', 50)], { each: [ahead('a', 50, 0)], runs_out: run }), NOW)
    expect(none).toEqual({ head: 'Enough until about 10 December', under: null })
  })

  test('no run out: enough until the next dated change', () => {
    const change = { at: '2027-01-04T00:00:00.000Z', factor: 1 }
    const each = [ahead('a', 50, 38)]
    expect(answer(view([account('a', 50)], { each, changes: [change] }), NOW)).toEqual({
      head: 'Enough until 4 January',
      under: unused,
    })
    expect(answer(view([account('a', 50)], { each: [ahead('a', 50, 2)] }), NOW)).toEqual({
      head: 'Enough for the next four weeks',
      under: null,
    })
  })

  test('a week only forecast to fill says from when, not that it is full', () => {
    const v = view([account('a', 68)], { each: [ahead('a', 68, 0, { full_at: at(20) })] })
    expect(subscriptionRows(v, NOW)[0]?.words).toMatch(/^Full from \w+ \d\d:\d\d, others have room$/)
  })

  test('no forecast', () => {
    const v = view([account('a', 20)], null, { pool_reason: '3 whole days of samples, 7 are needed' })
    expect(answer(v, NOW).head).toBe('No forecast yet: 3 whole days of samples, 7 are needed.')
    expect(subscriptionRows(v, NOW)[0]).toMatchObject({ used: 20, ahead: null, words: 'No forecast' })
  })

  test('the rows add up to the pool', () => {
    const rows = [account('a', 20), account('b', 65, { units: { session: 4, weekly: 2 } })]
    const left = subscriptionRows(view(rows, null), NOW).reduce(
      (s, r) => s + (r.units * (100 - (r.used ?? 0))) / 100,
      0,
    )
    const v = view(rows, { units: 3, left_now: left })
    expect(chartPoints(v.pool as NonNullable<typeof v.pool>).at(-1)?.usual).toBeCloseTo((1.5 / 3) * 100, 1)
  })

  test('done without you: what ends by itself, with its end', () => {
    const rows = [
      account('a', 20, { mode: mode({ kind: 'drain', until: 'reset', why: 'resets soon' }) }),
      account('b', 100, { closed: { closed: 'session-max', why: 'the 5 h window is full', opens_at: at(2) } }),
      account('c', 10, { mode: mode({ kind: 'reserve', for: 'fable' }) }),
    ]
    expect(doneWithoutYou(view(rows, null), NOW).map((l) => [l.words, l.ends.replace(/\d\d:\d\d/, 'T')])).toEqual([
      ['a: Fill first', 'until the reset'],
      ['b takes no work: its five hours are used up', 'until T'],
    ])
  })

  test('an offer is its words for a person, and is left out without them', () => {
    const offer = (id: string, words?: string, used: string[] = []) =>
      ({ id, note: 'ledger words, 4pm PT', words, used }) as unknown as NonNullable<AccountsView['offers']>[number]
    expect(offerLines([offer('a', 'Usage counts half'), offer('b'), offer('c', 'Free resets', ['me'])])).toEqual([
      { key: 'a', words: 'Usage counts half' },
      { key: 'c', words: 'Free resets. Used on me.' },
    ])
  })
})
