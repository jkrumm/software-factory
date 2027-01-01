import { whenWords, dayWords } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { type AccountReading, claudeShort, pickAccount, readingFreshness } from '../../src/domains/capacity/accounts.ts'
import { type AdmissionInputs, checkAdmission } from '../../src/domains/capacity/admission.ts'
import { effectiveScope } from '../../src/domains/capacity/queue-state.ts'
import { MAX_LEADS } from '@software-factory/contract/project'
import { type Claimant, claimRoom, holdsClaim } from '../../src/domains/capacity/claims.ts'
import {
  describeMemory,
  loadCeilingOf,
  memoryReadingOf,
  overLoad,
  overMemory,
  sustainedSwapoutMb,
  swapUsedBytes,
} from '../../src/domains/capacity/host.ts'
import { hostRule, planningSettings } from '../../src/app/planning-settings.ts'
import { laneRoom } from '../../src/domains/capacity/lanes.ts'
import { growthMib, heldNeeds, isParked, learnedPeakMib, measuringPeaks } from '../../src/domains/capacity/costs.ts'
import {
  FRESH_STEP_MS,
  isShortStep,
  releaseSlot,
  reservedStartMs,
  slotCounts,
  SLOT_LEASE_MS,
  type SlotRow,
  type SlotFit,
  slotLines,
  slotLiveIn,
  touchSlots,
  WAITER_TTL_MS,
} from '../../src/domains/capacity/slots.ts'
import { type IssueId, issueId } from '../../src/kernel/ids.ts'

const HOUR = 3_600_000
const WEEK = 7 * 24 * HOUR
const now = new Date('2026-11-07T12:00:00Z')
const at = (ms: number) => new Date(now.getTime() + ms)
const reading = (account: string, extra: Partial<AccountReading> = {}): AccountReading => ({
  account,
  readAt: now,
  sampledAt: at(-60_000),
  enabled: true,
  authOk: true,
  fiveHourUsed: 20,
  weeklyUsed: 30,
  fiveHourResetsAt: at(3_600_000),
  weeklyResetsAt: at(WEEK / 2),
  exhaustedUntil: null,
  open: true,
  position: 1,
  reason: 'home',
  closedWhy: null,
  opensAt: null,
  wallResetAt: null,
  ...extra,
})
const id = (n: number): IssueId => issueId(n)
const claimant = (n: number, urgent = false): Claimant => ({ issue: id(n), urgent })

describe('claudeShort: every Claude account closed on its weekly window', () => {
  const weekly = (account: string, extra: Partial<AccountReading> = {}) =>
    reading(account, {
      open: false,
      position: null,
      reason: null,
      weeklyUsed: 96,
      closedWhy: 'weekly at 96 %, at its ceiling of 95 %',
      ...extra,
    })

  test('is short only when every account that takes work is closed on its weekly window', () => {
    expect(claudeShort([weekly('a'), weekly('b')], now)).toBe(true)
    expect(claudeShort([weekly('a'), reading('b')], now)).toBe(false)
    // one account open on its weekly window is room enough
    expect(
      claudeShort([weekly('a'), weekly('b', { open: true, position: 1, closedWhy: null, weeklyUsed: 40 })], now),
    ).toBe(false)
  })

  test('a window at 100 % or the held-back allowance is the weekly window; a 5-hour closure or a mode is not', () => {
    expect(
      claudeShort(
        [
          weekly('a', {
            closedWhy: 'holding the unused sonnet allowance: weekly plus the allowance is at its ceiling of 95 %',
          }),
        ],
        now,
      ),
    ).toBe(true)
    expect(claudeShort([reading('a', { weeklyUsed: 100 })], now)).toBe(true)
    expect(claudeShort([weekly('a', { weeklyUsed: 50, closedWhy: 'its 5 h window is at 91 % (limit 90)' })], now)).toBe(
      false,
    )
    expect(
      claudeShort(
        [weekly('a', { weeklyUsed: 50, closedWhy: 'paused by its mode: sampled and checked, takes no work' })],
        now,
      ),
    ).toBe(false)
  })

  test('an account that cannot take work (disabled, not signed in, a stale reading) is left out; none left is not short', () => {
    expect(claudeShort([weekly('a'), reading('off', { enabled: false }), reading('out', { authOk: false })], now)).toBe(
      true,
    )
    expect(claudeShort([weekly('a'), reading('old', { sampledAt: at(-31 * 60_000) })], now)).toBe(true)
    expect(claudeShort([weekly('a'), reading('never', { sampledAt: null })], now)).toBe(true)
    // an aging sample still counts: its open account keeps the accounts from being short
    expect(claudeShort([weekly('a'), reading('aging', { sampledAt: at(-25 * 60_000) })], now)).toBe(false)
    expect(claudeShort([weekly('a', { sampledAt: at(-25 * 60_000) })], now)).toBe(true)
    expect(claudeShort([reading('off', { enabled: false })], now)).toBe(false)
    expect(claudeShort([], now)).toBe(false)
  })
})

describe('accounts: the package decides, the server seats', () => {
  const base = { loaded: new Set<string>(), leads: new Map<string, number>(), now }

  test('it picks the open account first in the package order, whatever the windows say', () => {
    const readings = [
      reading('a', { position: 2, weeklyUsed: 10 }),
      reading('b', { position: 1, weeklyUsed: 90 }),
      reading('c', { open: false, position: null, closedWhy: 'paused by its mode' }),
    ]
    expect(pickAccount({ ...base, readings })).toMatchObject({ picked: { account: 'b' } })
  })

  test('a closed account is never picked, even with room and the best place', () => {
    const readings = [
      reading('a', { open: false, position: null, closedWhy: 'disabled' }),
      reading('b', { position: 5 }),
    ]
    expect(pickAccount({ ...base, readings })).toMatchObject({ picked: { account: 'b' } })
  })

  test('never a lead on an account a lead started on since its sample while its 5-hour window is hot', () => {
    const readings = [reading('a', { position: 1, fiveHourUsed: 80 }), reading('b', { position: 2, fiveHourUsed: 20 })]
    expect(pickAccount({ ...base, readings, loaded: new Set(['a', 'b']) })).toMatchObject({ picked: { account: 'b' } })
  })

  test('an account with no 5-hour window takes leads at once; one with a window above 70 % takes one per sample', () => {
    const none = reading('iu', { fiveHourUsed: null, weeklyUsed: 25 })
    const high = reading('me', { fiveHourUsed: 80 })
    const low = reading('lo', { fiveHourUsed: 70 })
    const paced = { ...base, loaded: new Set(['iu', 'me', 'lo']) }
    expect(pickAccount({ ...paced, readings: [none] })).toMatchObject({ picked: { account: 'iu' } })
    expect(pickAccount({ ...paced, readings: [low] })).toMatchObject({ picked: { account: 'lo' } })
    expect(pickAccount({ ...paced, readings: [high] })).toMatchObject({
      picked: null,
      why: 'the open accounts took a lead since their last sample',
    })
  })

  test('a spent account is never picked, whatever its verdict says: iu at 100 % weekly with no 5-hour window, me and me2 at their 5-hour ceiling', () => {
    const iu = (extra: Partial<AccountReading> = {}) =>
      reading('iu', { fiveHourUsed: null, weeklyUsed: 100, position: 3, ...extra })
    const walled = [
      reading('me', {
        open: false,
        position: null,
        fiveHourUsed: 94,
        closedWhy: 'its 5 h window is at 94 % (limit 90)',
      }),
      reading('me2', {
        open: false,
        position: null,
        fiveHourUsed: 94,
        closedWhy: 'its 5 h window is at 94 % (limit 90)',
      }),
    ]
    // the package closed it: nothing is picked
    expect(
      pickAccount({
        ...base,
        readings: [...walled, iu({ open: false, position: null, closedWhy: 'weekly at 100 %' })],
      }),
    ).toMatchObject({ picked: null })
    // a verdict that still says open (a lagging weekly figure) does not start a lead on it
    expect(pickAccount({ ...base, readings: [...walled, iu()] })).toMatchObject({ picked: null })
    expect(pickAccount({ ...base, readings: [iu({ weeklyUsed: 30, exhaustedUntil: at(HOUR) })] })).toMatchObject({
      picked: null,
    })
    const none = pickAccount({ ...base, readings: [...walled, iu({ weeklyResetsAt: at(HOUR) })] })
    expect(none).toMatchObject({ picked: null, opensAt: at(HOUR) })
    expect(none.picked === null && none.why).toContain('iu spent: weekly at 100 %')
    // an open account behind it still takes the lead
    expect(pickAccount({ ...base, readings: [iu({ position: 1 }), reading('me', { position: 2 })] })).toMatchObject({
      picked: { account: 'me' },
    })
  })

  test("a project's list: an open account outside it is never picked, even when it is the only one open", () => {
    const readings = [reading('a', { position: 1 }), reading('b', { position: 2 })]
    expect(pickAccount({ ...base, readings, allowed: ['b'] })).toMatchObject({ picked: { account: 'b' } })
    const outside = [reading('a'), reading('b', { open: false, position: null, closedWhy: 'paused by its mode' })]
    expect(pickAccount({ ...base, readings: outside, allowed: ['b'] })).toMatchObject({ picked: null })
  })

  test('no list, null or an empty one is today: every account is a candidate', () => {
    const readings = [reading('a', { position: 2 }), reading('b', { position: 1 })]
    const today = pickAccount({ ...base, readings })
    expect(pickAccount({ ...base, readings, allowed: null })).toEqual(today)
    expect(pickAccount({ ...base, readings, allowed: [] })).toEqual(today)
    expect(today).toMatchObject({ picked: { account: 'b' } })
  })

  test('with no listed account free the wait names the list, each reason, a missing name and the first to open', () => {
    const readings = [
      reading('a', { open: false, position: null, closedWhy: 'its 5 h window is at 91 %', opensAt: at(7_200_000) }),
      reading('b', { open: false, position: null, closedWhy: 'paused by its mode', opensAt: at(3_600_000) }),
      reading('c'),
    ]
    const pick = pickAccount({ ...base, readings, allowed: ['a', 'b', 'ghost'] })
    expect(pick).toMatchObject({ picked: null, opensAt: at(3_600_000) })
    const why = pick.picked === null ? pick.why : ''
    expect(why).toContain("the project's list (a, b, ghost)")
    expect(why).toContain('a its 5 h window is at 91 %')
    expect(why).toContain('b paused by its mode')
    expect(why).toContain('no reading carries ghost')
    expect(why).toContain(`b, which opens at ${whenWords(at(3_600_000))}`)
    // full rather than closed is a window wait too, and a list of unread accounts only still names itself
    const full = pickAccount({
      ...base,
      readings: [reading('a', { fiveHourUsed: 80 })],
      loaded: new Set(['a']),
      allowed: ['a'],
    })
    expect(full.picked === null && full.why).toContain('a took a lead since its last sample')
    // an account the package calls open but its own limit spent is no free account of the list
    const spent = pickAccount({
      ...base,
      readings: [reading('a', { weeklyUsed: 100, weeklyResetsAt: at(HOUR) })],
      allowed: ['a'],
    })
    expect(spent).toMatchObject({ picked: null, opensAt: at(HOUR) })
    expect(spent.picked === null && spent.why).toContain('a spent: weekly at 100 %')
    const unread = pickAccount({ ...base, readings: [reading('c')], allowed: ['ghost'] })
    expect(unread.picked === null && unread.why).toContain('no reading carries ghost')
  })

  test('never spills: with every account closed it says why and when the first one opens; stale readings admit nothing', () => {
    const closed = [
      reading('a', { open: false, position: null, closedWhy: 'its 5 h window is at 91 %', opensAt: at(3_600_000) }),
      reading('b', { open: false, position: null, closedWhy: 'paused by its mode', opensAt: at(7_200_000) }),
    ]
    const pick = pickAccount({ ...base, readings: closed })
    expect(pick).toMatchObject({ picked: null, opensAt: at(3_600_000) })
    expect(pick.picked === null && pick.why).toContain('a its 5 h window is at 91 %')
    expect(pick.picked === null && pick.why).toContain('b paused by its mode')
  })

  test('the tier of a reading is the age of its sample', () => {
    const tierAt = (sampledAt: Date | null) => readingFreshness(reading('a', { sampledAt }), now)
    expect([at(-10 * 60_000), at(-25 * 60_000), at(-31 * 60_000), null].map(tierAt)).toEqual([
      'fresh',
      'aging',
      'stale',
      'none',
    ])
  })

  test('it judges the sample, not the poll: a fresh or aging sample admits, a stale or missing one does not', () => {
    for (const minutes of [10, 25, 30]) {
      const readings = [reading('a', { sampledAt: at(-minutes * 60_000) })]
      expect(pickAccount({ ...base, readings })).toMatchObject({ picked: { account: 'a' } })
    }
    for (const sampledAt of [at(-31 * 60_000), null]) {
      expect(pickAccount({ ...base, readings: [reading('a', { sampledAt })] })).toMatchObject({
        picked: null,
        why: 'no fresh usage reading of any account',
      })
    }
  })
})

describe('the host', () => {
  const ceilings = { swapoutMbPer300s: 2048, swapUsedPct: 75 }

  test('either number over its ceiling keeps a new lead out, and the reason carries the numbers', () => {
    expect(overMemory({ swapoutMbPer300s: 2049, swapUsedPct: 10 }, ceilings)).toBe(true)
    expect(overMemory({ swapoutMbPer300s: 0, swapUsedPct: 75.1 }, ceilings)).toBe(true)
    expect(overMemory({ swapoutMbPer300s: 2048, swapUsedPct: 75 }, ceilings)).toBe(false)
    expect(describeMemory({ swapoutMbPer300s: 3100, swapUsedPct: 80 }, ceilings)).toBe(
      'swapouts 3100 MiB/300s (ceiling 2048), swap 80% of RAM (ceiling 75%)',
    )
    expect(overLoad(60.1, 60)).toBe(true)
    expect(overLoad(60, 60)).toBe(false)
  })

  test('the throughput rule: a load ceiling in multiples of the cores', () => {
    expect(loadCeilingOf(12, 3)).toBe(36)
    expect(loadCeilingOf(8, 2.5)).toBe(20)
    expect(loadCeilingOf(0, 3)).toBe(1)
  })

  test('the host rule: the load ceiling is the cores times the per-core multiple', () => {
    const settings = (env: Record<string, string>) => planningSettings(env, { cores: 12 })
    expect(hostRule(settings({}))).toEqual({ loadCeiling: 36 })
    expect(hostRule(settings({ FACTORY_LOAD_PER_CORE: '2' }))).toEqual({ loadCeiling: 24 })
  })

  test('swapouts are graded over the last 300 s of minute samples, so a lull between bursts keeps the gate shut (Issue 858)', () => {
    const now = new Date('2026-11-12T06:58:00Z')
    const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000)
    // 06:54 to 06:58 of the incident's neighbour: 6027, 0, 1507, 0, 11349 per 300 s -> 18,883 MiB in five minutes / 5
    const burst = [
      { at: at(0), swapoutMbPer300s: 0 },
      { at: at(1), swapoutMbPer300s: 11349 },
      { at: at(2), swapoutMbPer300s: 0 },
      { at: at(3), swapoutMbPer300s: 1507 },
      { at: at(4), swapoutMbPer300s: 6027 },
    ]
    expect(sustainedSwapoutMb(burst, now)).toBe(3777)
    expect(sustainedSwapoutMb(burst, now)).toBeGreaterThan(2048)
    // the burst leaves the window: five quiet minutes open the gate
    expect(sustainedSwapoutMb(burst, new Date(now.getTime() + 5 * 60_000))).toBe(0)
    // unreadable and stale samples count as nothing
    expect(
      sustainedSwapoutMb(
        [
          { at: at(0), swapoutMbPer300s: null },
          { at: at(9), swapoutMbPer300s: 9000 },
        ],
        now,
      ),
    ).toBe(0)
    expect(sustainedSwapoutMb([], now)).toBe(0)
  })

  test('vm.swapusage is read in bytes; the swapout counter gives a rate from two samples and starts over on a reboot', () => {
    expect(swapUsedBytes('total = 10240.00M  used = 9012.25M  free = 1227.75M  (encrypted)')).toBe(
      9012.25 * 1024 * 1024,
    )
    expect(swapUsedBytes('nonsense')).toBeNull()
    const base = { pageSize: 16_384, ramBytes: 32 * 1024 ** 3, swapUsedBytes: 8 * 1024 ** 3 }
    const first = memoryReadingOf({ ...base, before: null, now: { swapoutPages: 1000, at: 0 } })
    expect(first).toEqual({ swapoutMbPer300s: 0, swapUsedPct: 25 })
    // 65,536 pages x 16 KiB = 1 GiB in 150 s: 2 GiB per 300 s
    const second = memoryReadingOf({
      ...base,
      before: { swapoutPages: 1000, at: 0 },
      now: { swapoutPages: 66_536, at: 150_000 },
    })
    expect(second.swapoutMbPer300s).toBe(2048)
    const reboot = memoryReadingOf({
      ...base,
      before: { swapoutPages: 66_536, at: 0 },
      now: { swapoutPages: 5, at: 60_000 },
    })
    expect(reboot.swapoutMbPer300s).toBe(0)
  })
})

describe('claims in a repo', () => {
  test('leads: 2 claims two ordinary leads; the third has no claim and the reason names who holds them', () => {
    const holders = [claimant(1), claimant(2)]
    const third = claimRoom({ leads: 2, holders, owed: [], candidate: claimant(3) })
    expect(third).toMatchObject({ granted: false, heldBy: [id(1), id(2)] })
    expect(!third.granted && third.message).toBe(
      'it runs 2 of 2 leads (Issue 1, Issue 2); 2 is the limit in its project file (`leads:`)',
    )
    expect(claimRoom({ leads: 2, holders: [claimant(1)], owed: [], candidate: claimant(3) }).granted).toBe(true)
  })

  test('an unset `leads:` is stored as the most a repo takes: the refusal calls that number the default', () => {
    const holders = Array.from({ length: MAX_LEADS }, (_, n) => claimant(n + 1))
    const next = claimRoom({ leads: MAX_LEADS, holders, owed: [], candidate: claimant(MAX_LEADS + 1) })
    expect(!next.granted && next.message).toEndWith(`; ${MAX_LEADS} is the default`)
  })

  test('a fix has one more place than leads, and never uses up an ordinary one', () => {
    const full = [claimant(1)]
    expect(claimRoom({ leads: 1, holders: full, owed: [], candidate: claimant(2) }).granted).toBe(false)
    expect(claimRoom({ leads: 1, holders: full, owed: [], candidate: claimant(2, true) }).granted).toBe(true)
    const withFix = [claimant(5, true)]
    expect(claimRoom({ leads: 1, holders: withFix, owed: [], candidate: claimant(2) }).granted).toBe(true)
    expect(
      claimRoom({ leads: 1, holders: [claimant(1), claimant(5, true)], owed: [], candidate: claimant(6, true) })
        .granted,
    ).toBe(false)
  })

  test('resumed leads without a claim are served first: a new lead never takes the place one waits for', () => {
    const owed = [claimant(1)]
    expect(claimRoom({ leads: 1, holders: [], owed, candidate: claimant(2) })).toMatchObject({ granted: false })
    expect(claimRoom({ leads: 1, holders: [], owed, candidate: claimant(1) }).granted).toBe(true)
    // the younger resumed lead waits behind the older one
    expect(claimRoom({ leads: 1, holders: [], owed: [claimant(1), claimant(4)], candidate: claimant(4) }).granted).toBe(
      false,
    )
  })

  test('owed leads are ordered by the earliest wait end, then the Issue number; none counts itself or one behind it', () => {
    const owedAt = (n: number, minute: number, urgent = false): Claimant => ({
      issue: id(n),
      urgent,
      since: at(minute * 60_000),
    })
    // 494, 495, 496 woke in the order 495, 496, 494; one place is free
    const owed = [owedAt(494, 45), owedAt(495, 0), owedAt(496, 30)]
    const granted = (n: number, holders: Claimant[] = []) =>
      claimRoom({ leads: 1, holders, owed, candidate: owed.find((o) => o.issue === id(n)) as Claimant }).granted
    expect([494, 495, 496].filter((n) => granted(n))).toEqual([495])
    // the first holds the place: the others wait, and the reason counts only those ahead of them
    const held = [claimant(495)]
    expect([494, 496].map((n) => granted(n, held))).toEqual([false, false])
    const behind = claimRoom({
      leads: 1,
      holders: held,
      owed: owed.filter((o) => o.issue !== id(495)),
      candidate: owedAt(494, 45),
    })
    expect(!behind.granted && behind.message).toContain('1 resumed lead(s) are served first')
    // the same wait end: the lower Issue number first
    const tied = [owedAt(7, 5), owedAt(3, 5)]
    expect(claimRoom({ leads: 1, holders: [], owed: tied, candidate: tied[1] as Claimant }).granted).toBe(true)
    expect(claimRoom({ leads: 1, holders: [], owed: tied, candidate: tied[0] as Claimant }).granted).toBe(false)
    // a new lead is behind every owed lead
    expect(claimRoom({ leads: 1, holders: [], owed, candidate: claimant(1) }).granted).toBe(false)
  })

  test('property: while a place is free for the owed leads, one of them is always granted, and never more than the places', () => {
    let seed = 20_261_109
    const random = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % max
    }
    for (let round = 0; round < 500; round++) {
      const leads = 1 + random(3)
      const numbers = new Set<number>()
      while (numbers.size < 1 + random(6) + 1) numbers.add(1 + random(40))
      const [holderNumbers, owedNumbers] = [
        [...numbers].slice(0, random(leads + 2)),
        [...numbers].slice(random(leads + 2)),
      ]
      if (owedNumbers.length === 0) continue
      const holders = holderNumbers.map((n) => claimant(n, random(5) === 0))
      const owed: Claimant[] = owedNumbers.map((n) => ({
        issue: id(n),
        urgent: random(5) === 0,
        since: random(4) === 0 ? null : at(random(6) * 60_000),
      }))
      const ordinary = holders.filter((h) => !h.urgent).length
      const room = holders.length < leads + 1 && (ordinary < leads || owed.some((o) => o.urgent))
      const winners = owed.filter((o) => claimRoom({ leads, holders, owed, candidate: o }).granted)
      if (room) expect(winners.length).toBeGreaterThan(0)
      expect(winners.length).toBeLessThanOrEqual(leads + 1 - holders.length)
      // deterministic: the same inputs in another order grant the same Issues
      const shuffled = [...owed].reverse()
      expect(owed.filter((o) => claimRoom({ leads, holders, owed: shuffled, candidate: o }).granted)).toEqual(winners)
    }
  })

  test('which waits give the claim back: a person, a timer and a dependency; a stall keeps it', () => {
    for (const reason of ['decision', 'review', 'errand', 'timer', 'dependency'])
      expect(holdsClaim('waiting', reason)).toBe(false)
    for (const reason of ['wall', 'unreported', 'blocked', 'regressed'])
      expect(holdsClaim('waiting', reason)).toBe(true)
    expect(holdsClaim('working', null)).toBe(true)
    expect(holdsClaim('watching', null)).toBe(true) // the claim row stays for the host's counts; the repo's limit skips it (`buildingClaims`)
    for (const state of ['settling', 'queued', 'closed']) expect(holdsClaim(state, null)).toBe(false)
  })
})

describe('admission', () => {
  const inputs = (extra: Partial<AdmissionInputs> = {}): AdmissionInputs => ({
    now,
    state: 'run',
    leads: 1,
    holders: [],
    owed: [],
    candidate: claimant(1),
    lane: null,
    load: 3,
    loadCeiling: 60,
    memory: { swapoutMbPer300s: 0, swapUsedPct: 10 },
    memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 75 },
    accounts: [reading('a')],
    loaded: new Set(),
    leadsByAccount: new Map(),
    ...extra,
  })

  test('nothing in the way admits it on an account', () => {
    expect(checkAdmission(inputs())).toMatchObject({ admit: true, account: { account: 'a' } })
  })

  test("a red doctor refuses the project's lead with its own words, after a drain and before the host's readings", () => {
    const words = 'lab cannot run on this host: lab seed missing'
    const refused = checkAdmission(inputs({ doctor: words, load: 99 }))
    expect(refused).toMatchObject({ admit: false, refusal: { kind: 'doctor', message: words, opensAt: null } })
    expect(checkAdmission(inputs({ doctor: words, state: 'drain' }))).toMatchObject({ refusal: { kind: 'drain' } })
    expect(checkAdmission(inputs({ doctor: null }))).toMatchObject({ admit: true })
  })

  test("a project's drain names the project and how it ends; the queue's drain names the whole queue", () => {
    expect(checkAdmission(inputs({ state: 'drain', stateProject: 'weatherorb' }))).toMatchObject({
      refusal: {
        kind: 'drain',
        message: 'weatherorb is draining; nothing new of it starts until factory queue set run --project weatherorb',
      },
    })
    expect(checkAdmission(inputs({ state: 'drain' }))).toMatchObject({
      refusal: {
        kind: 'drain',
        message: 'the whole queue is draining; nothing new starts until factory queue set run',
      },
    })
  })

  test("an incident passes its project's drain with room, every other rule still applies; the queue's drain holds it", () => {
    const fix = claimant(1, true)
    expect(checkAdmission(inputs({ state: 'drain', stateProject: 'weatherorb', candidate: fix }))).toMatchObject({
      admit: true,
      account: { account: 'a' },
    })
    expect(
      checkAdmission(inputs({ state: 'drain', stateProject: 'weatherorb', candidate: fix, load: 99 })),
    ).toMatchObject({ refusal: { kind: 'load' } })
    expect(checkAdmission(inputs({ state: 'drain', stateProject: 'weatherorb' }))).toMatchObject({
      refusal: { kind: 'drain' },
    })
    expect(checkAdmission(inputs({ state: 'drain', candidate: fix }))).toMatchObject({ refusal: { kind: 'drain' } })
  })

  test("a drain's message says since when, who set it and why; none given reads as no reason given", () => {
    const setAt = new Date('2026-11-22T23:10:00Z')
    const message = (stateSwitch: AdmissionInputs['stateSwitch'], stateProject: string | null = 'weatherorb') => {
      const verdict = checkAdmission(inputs({ state: 'drain', stateProject, stateSwitch }))
      return verdict.admit ? null : verdict.refusal.message
    }
    expect(message({ setAt, setBy: 'owner', reason: 'I rewrite it by hand.', until: null, lapsed: false })).toBe(
      `weatherorb is draining since ${dayWords('2026-11-22')}, set by the owner: I rewrite it by hand; nothing new of it starts until factory queue set run --project weatherorb`,
    )
    expect(message({ setAt, setBy: 'orchestrator', reason: null, until: null, lapsed: false }, null)).toBe(
      `the whole queue is draining since ${dayWords('2026-11-22')}, set by the orchestrator: no reason given; nothing new starts until factory queue set run`,
    )
    // set before the factory recorded who
    expect(message({ setAt, setBy: null, reason: null, until: null, lapsed: false })).toContain(
      `since ${dayWords('2026-11-22')}, setter not recorded: no reason given`,
    )
  })

  test("the more restrictive scope names the state: a project's drain under a running queue is the project's, a drained queue is the queue's", () => {
    const states = (global: 'run' | 'drain', project: 'run' | 'drain') => ({
      global,
      projects: new Map([['weatherorb', project]]),
      prios: new Map(),
      switches: new Map(),
    })
    expect(effectiveScope(states('run', 'drain'), 'weatherorb')).toEqual({ state: 'drain', project: 'weatherorb' })
    expect(effectiveScope(states('drain', 'drain'), 'weatherorb')).toEqual({ state: 'drain', project: null })
    expect(effectiveScope(states('drain', 'run'), 'weatherorb')).toEqual({ state: 'drain', project: null })
    expect(effectiveScope(states('run', 'run'), 'weatherorb')).toEqual({ state: 'run', project: null })
  })

  test('the first rule that says no wins: drain, load, memory, claim, then the account', () => {
    const everything = inputs({
      state: 'drain',
      load: 99,
      memory: { swapoutMbPer300s: 5000, swapUsedPct: 90 },
      holders: [claimant(9)],
      accounts: [reading('a', { open: false, position: null, closedWhy: 'its 5 h window is full' })],
    })
    const kind = (extra: Partial<AdmissionInputs>) => {
      const verdict = checkAdmission({ ...everything, ...extra })
      return verdict.admit ? 'admit' : verdict.refusal.kind
    }
    expect(kind({})).toBe('drain')
    expect(kind({ state: 'run' })).toBe('load')
    expect(kind({ state: 'run', load: 1 })).toBe('memory')
    expect(kind({ state: 'run', load: 1, memory: null })).toBe('claim')
    expect(kind({ state: 'run', load: 1, memory: null, holders: [] })).toBe('window')
    expect(kind({ state: 'run', load: 1, memory: null, holders: [], accounts: [reading('a')] })).toBe('admit')
  })

  test('an account with an open window takes a lead whatever number it runs', () => {
    const accounts = [
      reading('iu', { position: 1, fiveHourUsed: null, weeklyUsed: 25 }),
      reading('me', { position: 2, fiveHourUsed: 40, weeklyUsed: 40 }),
    ]
    for (const held of [0, 2, 64, 500]) {
      const verdict = checkAdmission(inputs({ accounts, leadsByAccount: new Map([['iu', held]]) }))
      expect(verdict).toMatchObject({ admit: true, account: { account: 'iu' } })
    }
  })

  test("of two accounts in one place the one with fewer leads is picked; the package's order comes first", () => {
    const pick = (position: number) =>
      checkAdmission(
        inputs({
          accounts: [reading('a', { position: 1 }), reading('b', { position })],
          leadsByAccount: new Map([
            ['a', 5],
            ['b', 1],
          ]),
        }),
      )
    expect(pick(1)).toMatchObject({ admit: true, account: { account: 'b' } })
    expect(pick(2)).toMatchObject({ admit: true, account: { account: 'a' } })
  })

  test('every account closed answers `window`, with each reason and the first opening', () => {
    const closed = (account: string, opensAt: Date) =>
      reading(account, { open: false, position: null, closedWhy: 'its 5 h window is full', opensAt })
    const verdict = checkAdmission(inputs({ accounts: [closed('iu', at(2 * HOUR)), closed('me', at(HOUR))] }))
    expect(verdict).toMatchObject({ admit: false, refusal: { kind: 'window', opensAt: at(HOUR) } })
    if (!verdict.admit) {
      expect(verdict.refusal.message).toContain('iu its 5 h window is full; me its 5 h window is full')
    }
  })

  test('an account the package closes keeps a new lead out with its reason and when it opens', () => {
    expect(checkAdmission(inputs({ accounts: [reading('a', { weeklyUsed: 97 })] }))).toMatchObject({ admit: true })
    const closed = reading('a', {
      open: false,
      position: null,
      closedWhy: 'weekly at 100 %, at its ceiling of 95 %',
      opensAt: at(WEEK / 2),
    })
    const refused = checkAdmission(inputs({ accounts: [closed] }))
    expect(refused).toMatchObject({ admit: false, refusal: { kind: 'window', opensAt: at(WEEK / 2) } })
    if (!refused.admit) expect(refused.refusal.message).toContain('weekly at 100 %')
  })

  test('the memory reason says memory and the numbers; a reading that could not be taken admits without it', () => {
    const held = checkAdmission(inputs({ memory: { swapoutMbPer300s: 3100, swapUsedPct: 80 } }))
    expect(held).toMatchObject({ admit: false, refusal: { kind: 'memory' } })
    expect(!held.admit && held.refusal.message).toBe(
      'the host is short of memory: swapouts 3100 MiB/300s (ceiling 2048), swap 80% of RAM (ceiling 75%)',
    )
    expect(checkAdmission(inputs({ memory: null, load: null })).admit).toBe(true)
  })

  test('a full lane says lane before the repo claims and the account, and names who holds it', () => {
    const full = { name: 'apple', cap: 1, holders: [id(9)] }
    const verdict = checkAdmission(inputs({ leads: 2, lane: full }))
    expect(verdict).toMatchObject({ admit: false, refusal: { kind: 'lane' } })
    expect(!verdict.admit && verdict.refusal.message).toBe('lane apple is full (1 of 1): Issue 9')
    // the sharper reason wins over a full repo; without a lane the repo's claims speak
    expect(checkAdmission(inputs({ holders: [claimant(8)], lane: full }))).toMatchObject({ refusal: { kind: 'lane' } })
    expect(checkAdmission(inputs({ holders: [claimant(8)] }))).toMatchObject({ refusal: { kind: 'claim' } })
    // the lane before the account
    expect(
      checkAdmission(inputs({ leads: 2, lane: full, accounts: [reading('a', { fiveHourUsed: 99 })] })),
    ).toMatchObject({ refusal: { kind: 'lane' } })
    expect(checkAdmission(inputs({ leads: 2, lane: { ...full, holders: [] } })).admit).toBe(true)
  })
})

describe('lanes', () => {
  test('room is left under the cap; a fix and an uncapped lane are never held', () => {
    const lane = { name: 'apple', cap: 2, holders: [id(1)] }
    expect(laneRoom({ lane, urgent: false })).toEqual({ granted: true })
    expect(laneRoom({ lane: { ...lane, holders: [id(1), id(2)] }, urgent: false })).toMatchObject({ granted: false })
    expect(laneRoom({ lane: { ...lane, holders: [id(1), id(2)] }, urgent: true })).toEqual({ granted: true })
    expect(laneRoom({ lane: null, urgent: false })).toEqual({ granted: true })
  })
})

describe('test slots', () => {
  const open: SlotFit = { peakMib: null, freeMib: null, growthMib: 0, max: 2, loadOk: true, headroomMib: 2048 }
  const call = (rows: SlotRow[], who: string, at: Date, slots = 2, fit: SlotFit = { ...open, max: slots }) =>
    touchSlots(rows, { id: who, name: who, slots, runMs: 1_800_000, fit }, at)

  test('the first callers get the slots, the third waits in line behind them', () => {
    const a = call([], 'a', now)
    const b = call(a.rows, 'b', now)
    const c = call(b.rows, 'c', now)
    expect([a.view.granted, b.view.granted, c.view.granted]).toEqual([true, true, false])
    expect([a.view.slot, b.view.slot]).toEqual([1, 2])
    expect(c.view).toMatchObject({ granted: false, ahead: 0, runMs: 1_800_000 })
  })

  describe('a holder whose command stands on a slot call of its own', () => {
    const ask = (rows: SlotRow[], who: string, when: Date, under?: string) =>
      touchSlots(rows, { id: who, name: who, slots: 2, runMs: 1_800_000, fit: open, under }, when)
    /** Both places held, another Apple step runs, `check` waits, and `outer`'s nested Apple step joins the line. */
    const standing = () => {
      let rows = ask([], 'x-apple', now).rows
      rows = ask(rows, 'outer', now).rows
      rows = ask(rows, 'check', at(1000)).rows
      expect(ask(rows, 'check', at(1500)).view.granted).toBe(false)
      return ask(rows, 'inner-apple', at(2000), 'outer')
    }

    test('takes no place: a waiting check is granted one while the nested Apple step stands in the line', () => {
      const inner = standing()
      expect(inner.view).toMatchObject({ granted: false, kind: 'class' })
      const check = ask(inner.rows, 'check', at(3000))
      expect(check.view).toMatchObject({ granted: true, slot: 3 })
      expect(slotCounts(check.rows, at(3000))).toMatchObject({ holders: 2 })
    })

    test('counts again when the nested call ends, and goes on past the limit without queueing', () => {
      const check = ask(standing().rows, 'check', at(3000))
      const rows = releaseSlot(check.rows, 'inner-apple').rows
      expect(ask(rows, 'outer', at(4000)).view).toMatchObject({ granted: true, slot: 2 })
      expect(slotCounts(rows, at(4000))).toMatchObject({ holders: 3 })
      expect(ask(rows, 'later', at(4000)).view.why).toContain('all 2 slots are busy')
    })

    test('counts again when a killed nested call lapses, waiting or holding', () => {
      const waiting = standing().rows
      const lapsed = at(2000 + WAITER_TTL_MS + 1)
      expect(slotCounts(waiting, at(2000))).toMatchObject({ holders: 1 })
      expect(slotCounts(waiting, lapsed)).toMatchObject({ holders: 2 })
      const alone = releaseSlot(releaseSlot(waiting, 'x-apple').rows, 'check').rows
      const held = ask(alone, 'inner-apple', at(3000), 'outer').rows
      expect(slotCounts(held, at(3000))).toMatchObject({ holders: 1 })
      const renewed = ask(held, 'outer', at(SLOT_LEASE_MS - 1)).rows
      expect(slotCounts(renewed, at(3000 + SLOT_LEASE_MS + 1))).toMatchObject({ holders: 1 })
      expect(renewed.find((row) => row.id === 'outer')?.slot).toBe(2)
    })

    test('counts for nothing while its call runs on a step host, outside this line', () => {
      const rows = ask([], 'outer', now).rows
      const there = ask(rows, 'there', now, 'outer').rows.map((row) =>
        row.id === 'there' ? { ...row, host: 'box' } : row,
      )
      expect(slotCounts(there, now)).toMatchObject({ holders: 0 })
    })
  })

  test('while swap in use grows, a second step waits whatever memory is free; the first is never held back', () => {
    const growing: SlotFit = { ...open, freeMib: 60_000, swapGrowing: true }
    const a = call([], 'a', now, 2, growing)
    const b = call(a.rows, 'b', now, 2, growing)
    expect(a.view.granted).toBe(true)
    expect(b.view).toMatchObject({ granted: false })
    expect(b.view.why).toContain('swap in use is growing')
    const settled = call(b.rows, 'b', at(1000), 2, { ...growing, swapGrowing: false })
    expect(settled.view.granted).toBe(true)
  })

  test('beyond the base, steps just granted count into the load until the reading shows them', () => {
    // 7 December 2026: the load read 8 as the whole line came back, and ran to 109 once the granted steps showed
    const quiet: SlotFit = { ...open, peakMib: 500, freeMib: 60_000, max: 8, load: 8, extraLoad: 36 }
    const ask = (rows: SlotRow[], who: string, when: Date, fit: SlotFit = quiet) => call(rows, who, when, 3, fit)
    let rows = ask([], 'a', now).rows
    for (const who of ['b', 'c', 'd']) rows = ask(rows, who, now).rows
    const fifth = ask(rows, 'e', now)
    expect(rows.filter((r) => r.slot !== null)).toHaveLength(4)
    expect(fifth.view.granted).toBe(false)
    expect(fifth.view.why).toContain('the load now plus 8 for each of the 4 steps started in the last minute')
    // the holders renew their leases until their load is in the reading
    rows = fifth.rows
    for (const ms of [25_000, 50_000]) for (const who of ['a', 'b', 'c', 'd']) rows = ask(rows, who, at(ms)).rows
    const later = at(FRESH_STEP_MS)
    expect(ask(rows, 'e', later, { ...quiet, load: 37 }).view.why).toBe(
      'the load now is over 36 for a slot beyond the first 3',
    )
    expect(ask(rows, 'e', later, { ...quiet, load: 30 }).view.granted).toBe(true)
  })

  describe('a step learned as short', () => {
    const runs = (n: number, cpuSeconds = 2, peakRssMib = 300) =>
      Array.from({ length: n }, () => ({ cpuSeconds, peakRssMib }))
    // tripped: a base slot is taken, one was granted a moment ago, so every other step waits for the load
    const tripped: SlotFit = { ...open, peakMib: 300, freeMib: 60_000, max: 4, loadOk: false, loadTripped: true }
    const ask = (rows: SlotRow[], id: string, short: boolean, fit: SlotFit = tripped) =>
      touchSlots(rows, { id, name: id, slots: 2, runMs: 1_800_000, fit, short }, now)

    test('is learned from 5 runs, a p90 of at most 60 CPU seconds and no peak over 2 GiB, never an Apple step', () => {
      expect(isShortStep('p unit', runs(5, 60, 2_048))).toBe(true)
      expect(isShortStep('p unit', runs(4))).toBe(false)
      expect(isShortStep('p unit', runs(5, 61))).toBe(false)
      expect(isShortStep('p unit', [...runs(4), ...runs(1, 2, 2_049)])).toBe(false)
      expect(isShortStep('p apple', runs(5))).toBe(false)
      // an unmeasured run teaches nothing; one long run in ten is under the p90, two are not
      expect(isShortStep('p unit', [...runs(4), { cpuSeconds: null, peakRssMib: 300 }])).toBe(false)
      expect(isShortStep('p unit', [...runs(9), ...runs(1, 90)])).toBe(true)
      expect(isShortStep('p unit', [...runs(8), ...runs(2, 90)])).toBe(false)
    })

    test('passes the load trip and the line; a third at once queues', () => {
      let rows = ask([], 'long', false).rows
      const waiter = ask(rows, 'waiter', false)
      expect(waiter.view.granted).toBe(false)
      rows = waiter.rows
      for (const id of ['s1', 's2']) {
        const short = ask(rows, id, true)
        expect(short.view.granted).toBe(true)
        rows = short.rows
      }
      expect(ask(rows, 's3', true).view.granted).toBe(false)
      expect(rows.find((row) => row.id === 'waiter')?.passedAt).toBeNull()
    })

    test('waits for no slot, but for memory and swap as any step', () => {
      const calm: SlotFit = { ...tripped, loadTripped: false, loadOk: true, max: 2 }
      const rows = ask(ask([], 'a', false, calm).rows, 'b', false, calm).rows
      expect(ask(rows, 's', true).view).toMatchObject({ granted: true, slot: 3 })
      expect(ask(rows, 's', true, { ...tripped, freeMib: 200 }).view.granted).toBe(false)
      expect(ask(rows, 's', true, { ...tripped, swapGrowing: true }).view.granted).toBe(false)
    })

    test('a host running short steps only is not empty: swap and memory still hold a long step', () => {
      const rows = ask([], 's1', true).rows
      expect(ask(rows, 'long', false, { ...tripped, swapGrowing: true }).view.granted).toBe(false)
      expect(ask(rows, 'long', false, { ...tripped, freeMib: 200 }).view.granted).toBe(false)
      expect(ask(rows, 'long', false).view.granted).toBe(true)
    })

    test('a lapsed lease taken back keeps the mark', () => {
      const back = touchSlots(
        [],
        { id: 's1', name: 's1', slots: 2, runMs: 1_000, fit: tripped, short: true, holding: true },
        now,
      )
      expect(back.rows[0]?.short).toBe(true)
    })

    test('its grant restarts no pace of the load trip', () => {
      // the one long step was granted past the pacing window, so the next long one is due
      const rows = ask([], 'long', false).rows.map((row) => ({ ...row, grantedAt: at(-600_000) }))
      const short = ask(rows, 's1', true)
      expect(ask(short.rows, 'next', false).view.granted).toBe(true)
    })
  })

  test('a slot goes back, and the waiter first in line takes it on its next call', () => {
    let rows = call(call([], 'a', now).rows, 'b', now).rows
    rows = call(rows, 'c', at(1000)).rows
    rows = releaseSlot(rows, 'a').rows
    expect(call(rows, 'c', at(2000)).view).toMatchObject({ granted: true, slot: 1 })
  })

  test('waiters are served in the order they asked', () => {
    let rows = call([], 'a', now, 1).rows
    rows = call(rows, 'first', at(1000), 1).rows
    rows = call(rows, 'second', at(2000), 1).rows
    rows = releaseSlot(rows, 'a').rows
    expect(call(rows, 'second', at(3000), 1).view).toMatchObject({ granted: false, ahead: 1 })
    expect(call(rows, 'first', at(3000), 1).view).toMatchObject({ granted: true })
  })

  test('a holder that stops renewing loses its slot at the next call of anyone; a waiter that stops asking leaves the line', () => {
    const held = call([], 'a', now, 1)
    expect(call(held.rows, 'b', at(SLOT_LEASE_MS - 1), 1).view.granted).toBe(false)
    expect(call(held.rows, 'b', at(SLOT_LEASE_MS + 1), 1).view.granted).toBe(true)
    const line = call(call([], 'a', now, 1).rows, 'ghost', at(1000), 1)
    expect(call(line.rows, 'b', at(1000 + WAITER_TTL_MS + 1), 1).rows.some((r) => r.id === 'ghost')).toBe(false)
  })

  test('a running command whose lease lapsed takes a slot back, past the limit when the others hold theirs', () => {
    const held = call([], 'a', now, 1)
    const lapsed = at(SLOT_LEASE_MS + 1)
    const taken = call(held.rows, 'b', lapsed, 1)
    expect(taken.view.granted).toBe(true)
    const waiting = call(taken.rows, 'c', lapsed, 1)
    expect(waiting.view.granted).toBe(false)
    const back = touchSlots(
      waiting.rows,
      { id: 'a', name: 'a', slots: 1, runMs: 1_800_000, fit: { ...open, max: 1 }, holding: true },
      lapsed,
    )
    expect(back.view).toMatchObject({ granted: true, slot: 2, ahead: 0 })
    expect(
      back.rows
        .filter((r) => r.slot !== null)
        .map((r) => r.id)
        .sort(),
    ).toEqual(['a', 'b'])
    // without the flag the same call is a waiter in line
    expect(call(waiting.rows, 'a', lapsed, 1).view.granted).toBe(false)
  })

  test('a renewal keeps the lease and the slot; the grant fixes the run limit', () => {
    const first = call([], 'a', now)
    const renewed = call(first.rows, 'a', at(20_000))
    expect(renewed.view).toMatchObject({ granted: true, slot: 1, runMs: 1_800_000 })
    expect(renewed.rows[0]?.leasedUntil).toEqual(at(20_000 + SLOT_LEASE_MS))
  })

  describe('the memory rule', () => {
    // two base slots, up to four; the step needs 18000 MiB, the host has 30000 free with 2048 headroom
    const fit: SlotFit = { peakMib: 18_000, freeMib: 30_000, growthMib: 0, max: 4, loadOk: true, headroomMib: 2048 }
    const withHolders = (count: number): SlotRow[] =>
      Array.from({ length: count }, (_, i) => ({
        id: `h${i}`,
        name: `h${i}`,
        requestedAt: now,
        seenAt: now,
        slot: i + 1,
        leasedUntil: at(SLOT_LEASE_MS),
        grantedAt: now,
        runMs: 1_800_000,
        rssMib: null,
        peakRssMib: null,
        why: null,
        cwd: null,
        passedAt: null,
        passedBy: null,
        whyKind: null,
        waitSplit: {},
      }))
    const cases: { name: string; holders: number; fit: Partial<SlotFit>; granted: boolean; why?: string }[] = [
      { name: 'a lone step is always granted', holders: 0, fit: { freeMib: 100 }, granted: true },
      { name: 'the second step is granted while it fits', holders: 1, fit: {}, granted: true },
      {
        name: 'the second step waits when peak and growth do not fit, and says memory',
        holders: 1,
        fit: { growthMib: 13_000 },
        granted: false,
        why: 'waiting for memory: needs 17.6 GiB',
      },
      {
        name: 'a base slot keeps no headroom: the step fits the free memory less growth (issue 1883)',
        holders: 1,
        fit: { peakMib: 2048, freeMib: 5990, growthMib: 2355, headroomMib: 2662 },
        granted: true,
      },
      {
        name: 'a base slot still waits when the step does not fit the free memory itself',
        holders: 1,
        fit: { peakMib: 4000, freeMib: 5990, growthMib: 2355, headroomMib: 2662 },
        granted: false,
        why: 'no headroom for a base slot',
      },
      {
        name: 'a slot beyond the base keeps the headroom',
        holders: 2,
        fit: { peakMib: 2048, freeMib: 6500, growthMib: 2355, headroomMib: 2662, max: 4 },
        granted: false,
        why: 'headroom 2.6 GiB',
      },
      {
        name: 'a tripped load tripwire holds the second base slot while the first is new',
        holders: 1,
        fit: {
          loadOk: false,
          loadTripped: true,
          loadWhy: 'load over 36 in each of the last 5 minutes (61, 64, 66, 63, 62)',
        },
        granted: false,
        why: 'one new step every 5 minutes until it settles',
      },
      {
        name: 'a lone step is granted even while the tripwire is tripped',
        holders: 0,
        fit: { loadOk: false, loadTripped: true },
        granted: true,
      },
      {
        name: 'one peak (load over the ceiling, tripwire not tripped) holds no base slot',
        holders: 1,
        fit: { loadOk: false },
        granted: true,
      },
      { name: 'an unknown peak grants a base slot', holders: 1, fit: { peakMib: null }, granted: true },
      { name: 'an unknown free memory grants a base slot', holders: 1, fit: { freeMib: null }, granted: true },
      {
        name: 'a slot beyond the base is granted when it fits and the load is low',
        holders: 2,
        fit: { freeMib: 60_000 },
        granted: true,
      },
      {
        name: 'a slot beyond the base needs the load to allow it',
        holders: 2,
        fit: { freeMib: 60_000, loadOk: false, load: 14, extraLoad: 12 },
        granted: false,
        why: 'the load now is over 12',
      },
      {
        name: 'a slot beyond the base needs a known peak',
        holders: 2,
        fit: { peakMib: null, freeMib: 60_000 },
        granted: false,
        why: 'no learned peak',
      },
      {
        name: 'a slot beyond the base needs known free memory',
        holders: 2,
        fit: { freeMib: null },
        granted: false,
        why: 'free-memory',
      },
      {
        name: 'a slot beyond the base waits when it does not fit',
        holders: 2,
        fit: { freeMib: 15_000 },
        granted: false,
        why: 'waiting for memory',
      },
      { name: 'max is a hard cap', holders: 4, fit: { freeMib: 900_000 }, granted: false, why: 'all 4 slots are busy' },
    ]
    for (const c of cases) {
      test(c.name, () => {
        const asked = call(withHolders(c.holders), 'w', now, 2, { ...fit, ...c.fit })
        expect(asked.view.granted).toBe(c.granted)
        if (c.why) expect(asked.view.why).toContain(c.why)
        else if (c.granted) expect(asked.view.why).toBeNull()
      })
    }

    test('the reason is a line of the view while the waiter asks, and a grant clears it', () => {
      const held = withHolders(1)
      const waiting = call(held, 'w', now, 2, { ...fit, growthMib: 13_000 })
      expect(slotLines(waiting.rows, now)).toEqual([`test slot wait "w": ${waiting.view.why}`])
      expect(slotLines(waiting.rows, at(WAITER_TTL_MS + 1))).toEqual([])
      const later = call(waiting.rows, 'w', at(1000), 2, fit)
      expect(later.view).toMatchObject({ granted: true, why: null })
    })

    test('a renewal saves the size of the holder and keeps its peak', () => {
      const first = call([], 'a', now)
      const input = { id: 'a', name: 'a', slots: 2, runMs: 1, fit: open }
      const sized = touchSlots(first.rows, { ...input, rssMib: 900, peakRssMib: 900 }, at(1000))
      const smaller = touchSlots(sized.rows, { ...input, rssMib: 400, peakRssMib: 400 }, at(2000))
      expect(smaller.rows[0]).toMatchObject({ rssMib: 400, peakRssMib: 900 })
    })
  })

  describe('small steps pass a big one that does not fit', () => {
    const MIN = 60_000
    // two base slots, up to six; the host has 1 GiB to give once the headroom is kept
    const mem = (growthMib: number, peakMib: number): SlotFit => ({
      peakMib,
      peakById: new Map([
        ['big', 5120],
        ['s1', 300],
        ['s2', 300],
        ['s3', 300],
        ['s4', 300],
      ]),
      freeMib: 3072,
      growthMib,
      max: 6,
      loadOk: true,
      headroomMib: 2048,
    })
    const ask = (rows: SlotRow[], who: string, ms: number, growth: number, peak: number) =>
      touchSlots(
        rows,
        { id: who, name: who, slots: 2, runMs: 1_800_000, fit: mem(growth, peak), passAfterMs: 10 * MIN },
        at(ms),
      )

    test('the three small steps are granted in turn and the big one keeps its place; after the window nothing passes it', () => {
      let rows = call([], 'h', now, 2, { ...open, max: 6 }).rows
      const big = ask(rows, 'big', 1000, 0, 5120)
      expect(big.view).toMatchObject({ granted: false })
      expect(big.view.why).toContain('waiting for memory')
      rows = big.rows
      const grants: boolean[] = []
      for (const [i, name] of ['s1', 's2', 's3'].entries()) {
        const small = ask(rows, name, 2000 + i * 1000, i * 300, 300)
        grants.push(small.view.granted)
        rows = small.rows
      }
      expect(grants).toEqual([true, true, true])
      const bigRow = rows.find((r) => r.id === 'big')
      expect(bigRow).toMatchObject({ slot: null, passedBy: 's1', passedAt: at(2000) })
      // the big one still asks, and its line says who passed it
      const again = ask(rows, 'big', 5000, 900, 5120)
      expect(again.view.granted).toBe(false)
      expect(again.view.why).toContain('passed by "s1"')
      rows = again.rows

      // after the window: a fourth small step does not pass, whatever it would fit
      const late = 2000 + 10 * MIN
      // (the running steps renew their leases and the big one keeps asking, as the CLI does every few seconds)
      for (let ms = 15_000; ms < late; ms += 10_000) {
        for (const id of ['h', 's1', 's2', 's3']) rows = ask(rows, id, ms, 900, 300).rows
        rows = ask(rows, 'big', ms, 900, 5120).rows
      }
      expect(rows.find((r) => r.id === 'big')).toMatchObject({ slot: null, passedAt: at(2000) })
      // (more memory has come free since: 1.2 GiB of steps fit now, the big one still does not)
      const s4 = touchSlots(
        rows,
        {
          id: 's4',
          name: 's4',
          slots: 2,
          runMs: 1_800_000,
          fit: { ...mem(900, 300), freeMib: 4096 },
          passAfterMs: 10 * MIN,
        },
        at(late),
      )
      expect(s4.view).toMatchObject({ granted: false, ahead: 1 })
      expect(s4.view.why).toContain('"big" ahead was passed for 10 min and its memory is reserved')
      // the steps end, memory frees: the big one is next, the small one waits behind it
      rows = ['h', 's1', 's2', 's3'].reduce((acc, id) => releaseSlot(acc, id).rows, s4.rows)
      const roomy: SlotFit = { ...mem(0, 5120), freeMib: 30_000 }
      const next = touchSlots(
        rows,
        { id: 'big', name: 'big', slots: 2, runMs: 1_800_000, fit: roomy, passAfterMs: 10 * MIN },
        at(late + 1000),
      )
      expect(next.view).toMatchObject({ granted: true })
      const behind = touchSlots(
        next.rows,
        {
          id: 's4',
          name: 's4',
          slots: 2,
          runMs: 1_800_000,
          fit: { ...roomy, peakMib: 300, growthMib: 5120 },
          passAfterMs: 10 * MIN,
        },
        at(late + 1500),
      )
      expect(behind.view.granted).toBe(true)
    })

    test("the line behind a waiter says how that waiter's size is known, not the caller's", () => {
      let rows = call([], 'h', now, 2, { ...open, max: 6 }).rows
      const guessed = { ...mem(0, 5120), peakFrom: 'default' as const }
      rows = touchSlots(
        rows,
        { id: 'big', name: 'big', slots: 2, runMs: 1, fit: guessed, passAfterMs: 10 * MIN },
        at(1000),
      ).rows
      const blocked = touchSlots(
        rows.map((r) =>
          r.id === 'h'
            ? { ...r, leasedUntil: at(12 * MIN) }
            : { ...r, seenAt: at(11 * MIN - 1000), passedAt: at(0), passedBy: 'x' },
        ),
        {
          id: 's1',
          name: 's1',
          slots: 2,
          runMs: 1,
          fit: { ...mem(0, 300), peakFromById: new Map([['big', 'default' as const]]) },
          passAfterMs: 10 * MIN,
        },
        at(11 * MIN),
      )
      expect(blocked.view.why).toContain('a guess: nothing of this project learned yet')
      expect(blocked.view.why).not.toContain('learned from the last runs')
    })

    test('after the window a step still passes a head that fits beside it once the holders from before the passing end', () => {
      // h holds 4 GiB of the host's used memory since before the big step asked; big (5 GiB) was passed once, 10 min ago
      let rows = call([], 'h', now, 2, { ...open, max: 6 }).rows
      rows = touchSlots(
        rows,
        { id: 'h', name: 'h', slots: 2, runMs: 1, fit: open, rssMib: 4096, peakRssMib: 4096 },
        at(500),
      ).rows
      rows = ask(rows, 'big', 1000, 0, 5120).rows
      rows = ask(rows, 's1', 2000, 0, 300).rows
      expect(rows.find((r) => r.id === 'big')).toMatchObject({ passedBy: 's1', passedAt: at(2000) })
      const late = 2000 + 10 * MIN
      for (let ms = 15_000; ms < late; ms += 10_000) {
        for (const id of ['h', 's1']) rows = ask(rows, id, ms, 0, 300).rows
        rows = ask(rows, 'big', ms, 0, 5120).rows
      }
      const hOnly = rows.map((r) => (r.id === 'h' ? { ...r, rssMib: 4096 } : r))
      const fits = (freeMib: number, heldPeakById?: Map<string, number | null>) =>
        touchSlots(
          hOnly,
          {
            id: 's2',
            name: 's2',
            slots: 2,
            runMs: 1,
            fit: { ...mem(0, 300), freeMib, ...(heldPeakById ? { heldPeakById } : {}) },
            passAfterMs: 10 * MIN,
          },
          at(late),
        ).view
      // 5120 + 300 + 2048 = 7468 needs 3372 free now beside h's 4096 that ends: it fits
      expect(fits(3372).granted).toBe(true)
      // 100 MiB less and the head would no longer fit beside the step: the freeze holds
      const held = fits(3371)
      expect(held.granted).toBe(false)
      expect(held.why).toContain('its memory is reserved')
      // the passer s1 still grows by 1000 MiB (learned 1000, resident 0): the head has to fit beside that growth too
      const growing = new Map<string, number | null>([['s1', 1000]])
      expect(fits(3372 + 1000, growing).granted).toBe(true)
      expect(fits(3372 + 999, growing).granted).toBe(false)
    })

    test('a small step that does not fit either does not pass', () => {
      const rows = call([], 'h', now, 2, { ...open, max: 6 }).rows
      const big = ask(rows, 'big', 1000, 0, 5120)
      const small = ask(big.rows, 's1', 2000, 3000, 300)
      expect(small.view.granted).toBe(false)
      expect(big.rows.find((r) => r.id === 'big')?.passedAt).toBeNull()
    })
  })

  describe('backfill: a step that ends before the reserved start passes a head that was passed for the whole window', () => {
    const MIN = 60_000
    // 2026-11-17 18:27: weatherorb test-py (7.1 GiB) at the head, 4.5 GiB free, two of the slots held, short steps behind it
    const row = (extra: Partial<SlotRow>): SlotRow => ({
      id: 'x',
      name: 'x',
      requestedAt: now,
      seenAt: at(11 * MIN),
      slot: null,
      leasedUntil: null,
      grantedAt: null,
      runMs: null,
      rssMib: null,
      peakRssMib: null,
      why: null,
      cwd: null,
      passedAt: null,
      passedBy: null,
      whyKind: null,
      waitSplit: {},
      ...extra,
    })
    const held = (id: string, rssMib: number): SlotRow =>
      row({ id, name: id, slot: id === 'h1' ? 1 : 2, leasedUntil: at(12 * MIN), grantedAt: now, rssMib })
    const big = row({ id: 'big', name: 'big', passedAt: now, passedBy: 'old' })
    const base: SlotRow[] = [held('h1', 3000), held('h2', 3000), big]
    // h1 is learned to run 30 min, h2 20 min: h2 ends 9 min from now (11 min in), and then big's 7270 MiB fit the free 4608 + 3000
    const fit = (stepRunMs: number | null, heldRunMsById?: Map<string, number | null>): SlotFit => ({
      peakMib: 300,
      peakById: new Map([['big', 7270]]),
      heldPeakById: new Map([
        ['h1', 3000],
        ['h2', 3000],
        ['s', 300],
      ]),
      heldRunMsById:
        heldRunMsById ??
        new Map([
          ['h1', 30 * MIN],
          ['h2', 20 * MIN],
        ]),
      stepRunMs,
      freeMib: 4608,
      growthMib: 0,
      max: 8,
      loadOk: true,
      headroomMib: 512,
    })
    const askStep = (rows: SlotRow[], f: SlotFit) =>
      touchSlots(rows, { id: 's', name: 's', slots: 2, runMs: 1_800_000, fit: f, passAfterMs: 10 * MIN }, at(11 * MIN))

    test('the reserved start is when the running steps are learned to free the head its memory', () => {
      expect(reservedStartMs(big, [held('h1', 3000), held('h2', 3000)], fit(null), 2, at(11 * MIN))).toBe(9 * MIN)
      // a holder with no learned run reads as ending now: the reservation is not later than the true one
      const unlearned = new Map<string, number | null>([
        ['h1', 30 * MIN],
        ['h2', null],
      ])
      expect(reservedStartMs(big, [held('h1', 3000), held('h2', 3000)], fit(null, unlearned), 2, at(11 * MIN))).toBe(0)
      // the head does not fit even with every holder gone, or its size is unknown: no reservation
      expect(reservedStartMs(big, [held('h1', 100), held('h2', 100)], fit(null), 2, at(11 * MIN))).toBeNull()
      expect(reservedStartMs({ ...big, id: 'other' }, [held('h1', 3000)], fit(null), 2, at(11 * MIN))).toBeNull()
    })

    test('a short step is granted and the big waiter keeps its reserved start', () => {
      const short = askStep(base, fit(5 * MIN))
      expect(short.view.granted).toBe(true)
      expect(short.rows.find((r) => r.id === 'big')).toMatchObject({ slot: null, passedAt: now, passedBy: 'old' })
      const holders = short.rows.filter((r) => r.slot !== null)
      const after = reservedStartMs(big, holders, fit(null), 2, at(11 * MIN))
      expect(after).toBe(9 * MIN)
    })

    test('a step that runs past the reserved start, or has no learned run, waits and says why', () => {
      const long = askStep(base, fit(10 * MIN))
      expect(long.view.granted).toBe(false)
      expect(long.view.why).toContain(
        '"big" ahead was passed for 10 min and its memory is reserved (free in ~9 min; this step runs ~10 min)',
      )
      expect(long.view.why).not.toContain('nothing passes it now')
      const unknown = askStep(base, fit(null))
      expect(unknown.view.granted).toBe(false)
      expect(unknown.view.why).toContain('this step has no learned run')
      // the step that ends exactly at the reserved start passes
      expect(askStep(base, fit(9 * MIN)).view.granted).toBe(true)
    })

    test('a holder past its learned run is taken to need as much longer as it has overrun, so a base slot does not idle behind it', () => {
      // h2 was learned to run 5 min and has run 11: it is 6 min over, so big's start is reserved 6 min out, not now
      const over = new Map<string, number | null>([
        ['h1', 30 * MIN],
        ['h2', 5 * MIN],
      ])
      expect(reservedStartMs(big, [held('h1', 3000), held('h2', 3000)], fit(null, over), 2, at(11 * MIN))).toBe(6 * MIN)
      expect(askStep(base, fit(5 * MIN, over)).view.granted).toBe(true)
      const long = askStep(base, fit(7 * MIN, over))
      expect(long.view.granted).toBe(false)
      expect(long.view.why).toContain('(free in ~6 min; this step runs ~7 min)')
    })

    test('the starvation guarantee holds: with no learned run of the holders nothing backfills', () => {
      const none = new Map<string, number | null>()
      expect(askStep(base, fit(1000, none)).view.granted).toBe(false)
    })
  })

  describe('what a wait waited for', () => {
    const mem = (peakMib: number): SlotFit => ({
      peakMib,
      freeMib: 3072,
      growthMib: 0,
      max: 6,
      loadOk: true,
      headroomMib: 2048,
    })
    test('the time between two calls counts to the reason of the first, and the grant hands the split over', () => {
      let rows = call([], 'h', now, 2, { ...open, max: 6 }).rows
      const input = (fit: SlotFit) => ({ id: 'w', name: 'w', slots: 1, runMs: 1_800_000, fit })
      // 1 s of the line on memory, then 3 s on the load gate, then it fits
      const first = touchSlots(rows, input(mem(5120)), at(0))
      expect(first.rows.find((r) => r.id === 'w')).toMatchObject({ whyKind: 'memory', waitSplit: {} })
      const second = touchSlots(first.rows, input({ ...mem(5120), loadOk: false }), at(1000))
      expect(second.rows.find((r) => r.id === 'w')).toMatchObject({ whyKind: 'load', waitSplit: { memory: 1000 } })
      const third = touchSlots(second.rows, input(mem(300)), at(4000))
      expect(third.view.granted).toBe(true)
      expect(third.waited).toEqual({ ms: 4000, split: { memory: 1000, load: 3000 } })
      expect(third.rows.find((r) => r.id === 'w')).toMatchObject({ whyKind: null })
      rows = third.rows
      // a renewal is no wait; nor is a grant at the first call
      expect(touchSlots(rows, input(mem(300)), at(5000)).waited).toBeUndefined()
      expect(call([], 'solo', now).waited).toBeUndefined()
    })

    test('the line, the slot count and the unsized step are told apart', () => {
      let rows = call([], 'h', now, 2, { ...open, max: 6 }).rows
      rows = call(rows, 'h2', now, 2, { ...open, max: 6 }).rows
      const busy = touchSlots(rows, { id: 'a', name: 'a', slots: 2, runMs: 1, fit: { ...mem(300), max: 2 } }, at(1000))
      expect(busy.rows.find((r) => r.id === 'a')?.whyKind).toBe('slots')
      expect(busy.view.kind).toBe('slots')
      const unsized = touchSlots(
        rows,
        { id: 'b', name: 'b', slots: 2, runMs: 1, fit: { ...mem(300), peakMib: null } },
        at(1000),
      )
      expect(unsized.rows.find((r) => r.id === 'b')?.whyKind).toBe('unsized')
      // a waiter behind one that would be granted waits on the line
      const ahead = touchSlots(rows, { id: 'c', name: 'c', slots: 2, runMs: 1, fit: { ...mem(300), max: 6 } }, at(2000))
      const behind = touchSlots(
        ahead.rows.map((r) => (r.id === 'c' ? { ...r, slot: null, leasedUntil: null } : r)),
        {
          id: 'd',
          name: 'd',
          slots: 2,
          runMs: 1,
          fit: { ...mem(300), max: 6, peakById: new Map([['c', 300]]) },
        },
        at(2500),
      )
      expect(behind.rows.find((r) => r.id === 'd')?.whyKind).toBe('line')
    })
  })

  describe('the ledger', () => {
    test('the learned peak is the p80 of the 8 newest measured peaks, so one inflated run does not set it', () => {
      expect(learnedPeakMib([])).toBeNull()
      expect(learnedPeakMib([null, null])).toBeNull()
      expect(learnedPeakMib([null, 300, 900, null])).toBe(900)
      expect(learnedPeakMib([100, 100, 100, 100, 100, 100, 100, 100, 5000])).toBe(100)
      expect(learnedPeakMib([7600, 5500, 5600, 5500, 5400])).toBe(5600)
      expect(learnedPeakMib([5400, 5500, 5600, 5500, 5500, 5500, 7600, 7600])).toBe(7600)
    })

    test('a failed run that stopped early does not lower the learned peak, one that peaked higher counts', () => {
      const green = (peakRssMib: number) => ({ peakRssMib, ok: true })
      const red = (peakRssMib: number) => ({ peakRssMib, ok: false })
      const early = [505, 2, 395, 484, 3, 152, 6].map(red)
      expect(learnedPeakMib(measuringPeaks([...early, green(1780)]))).toBe(1780)
      expect(learnedPeakMib(measuringPeaks(early))).toBeNull()
      expect(learnedPeakMib(measuringPeaks([red(2062), green(1780)]))).toBe(2062)
      expect(learnedPeakMib(measuringPeaks([red(5000)]))).toBe(5000)
      // a first run killed at the 2 GiB floor, recorded as its ceiling
      expect(learnedPeakMib(measuringPeaks([red(2048), ...early]))).toBe(2048)
    })

    test('growth is what each holder is learned to reach less what it holds, never negative', () => {
      const learned = new Map<string, number | null>([
        ['a', 8000],
        ['b', 100],
        ['c', null],
      ])
      const holders = [
        { name: 'a', rssMib: 3000 },
        { name: 'b', rssMib: 400 },
        { name: 'c', rssMib: null },
        { name: 'a', rssMib: null },
      ]
      expect(growthMib(holders, learned)).toBe(5000 + 8000)
    })

    test('a step a minute into its run that holds almost nothing is parked; a starting, unread or working one is not', () => {
      const holder = (ageMs: number, rssMib: number | null) => ({ grantedAt: new Date(now.getTime() - ageMs), rssMib })
      expect(isParked(holder(60_000, 1), now)).toBe(true)
      expect(isParked(holder(59_000, 1), now)).toBe(false)
      expect(isParked(holder(60_000, 32), now)).toBe(false)
      expect(isParked(holder(60_000, null), now)).toBe(false)
      expect(isParked({ grantedAt: null, rssMib: 1 }, now)).toBe(false)
    })

    test('of the parked steps the largest alone is held against the host, each figure on its own', () => {
      const step = (id: string, cores: number, growth: number, parked: boolean) => ({
        id,
        cores,
        growthMib: growth,
        parked,
      })
      const working = [step('a', 2, 1000, false), step('b', 3, 500, false)]
      expect(heldNeeds([])).toEqual([])
      expect(heldNeeds(working)).toEqual(working)
      expect(heldNeeds([step('a', 1, 100, false), step('b', 3, 500, true), step('c', 2, 4000, true)])).toEqual([
        step('a', 1, 100, false),
        step('b', 3, 0, true),
        step('c', 0, 4000, true),
      ])
    })
  })

  test('a slot held past half its limit has a line, derived at read', () => {
    const rows = call([], 'make test', now).rows
    expect(slotLines(rows, at(14 * 60_000))).toEqual([])
    expect(slotLines([{ ...rows[0], leasedUntil: at(3_600_000) } as SlotRow], at(20 * 60_000))).toEqual([
      'test slot 1 held by "make test" for 20 min, limit 30 min',
    ])
  })
})

describe('a slot is live work of the lead whose worktree its command started in', () => {
  const row = (extra: Partial<SlotRow>): SlotRow => ({
    id: 'x',
    name: 'make',
    requestedAt: now,
    seenAt: now,
    slot: 1,
    leasedUntil: at(SLOT_LEASE_MS),
    grantedAt: now,
    runMs: 1_800_000,
    rssMib: null,
    peakRssMib: null,
    why: null,
    cwd: '/w/factory-1-1/apps/server',
    passedAt: null,
    passedBy: null,
    whyKind: null,
    waitSplit: {},
    ...extra,
  })

  test('a holder in the worktree or below it, a waiter that still asks', () => {
    expect(slotLiveIn([row({})], '/w/factory-1-1', now)).toBe(true)
    expect(slotLiveIn([row({ cwd: '/w/factory-1-1' })], '/w/factory-1-1/', now)).toBe(true)
    expect(
      slotLiveIn([row({ slot: null, leasedUntil: null, seenAt: at(-WAITER_TTL_MS + 1) })], '/w/factory-1-1', now),
    ).toBe(true)
  })

  test('not another worktree with the same prefix, no directory, an expired lease, a waiter that gave up', () => {
    expect(slotLiveIn([row({ cwd: '/w/factory-1-10' })], '/w/factory-1-1', now)).toBe(false)
    expect(slotLiveIn([row({ cwd: null })], '/w/factory-1-1', now)).toBe(false)
    expect(slotLiveIn([row({ leasedUntil: at(-1) })], '/w/factory-1-1', now)).toBe(false)
    expect(
      slotLiveIn([row({ slot: null, leasedUntil: null, seenAt: at(-WAITER_TTL_MS - 1) })], '/w/factory-1-1', now),
    ).toBe(false)
  })
})
