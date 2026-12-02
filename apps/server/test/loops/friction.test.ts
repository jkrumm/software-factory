import { expect, test } from 'bun:test'
import { MAX_SIGNALS_PER_PASS } from '../../src/kernel/signal-budget.ts'
import {
  type FrictionCount,
  type JudgmentLedger,
  type JudgmentsModel,
  type SignalRequest,
  THRESHOLDS,
} from '@software-factory/contract'
import {
  errandsRepeated,
  isRetired,
  type KpiReading,
  kpisOffTarget,
  MIN_CLOSED,
  named,
  patternsOver,
  signalText,
  signalTitle,
  withinBudget,
} from '../../src/domains/improve/friction.ts'
import { groupKeyOf } from '../../src/domains/errands/match.ts'
import type { LoopFinding } from '../../src/domains/intake/model.ts'
import type { FinderIssue } from '../../src/domains/improve/finders.ts'
import type { ClosedFinding, Judged } from '../../src/domains/improve/ledger.ts'
import type { FrictionPassRecord } from '../../src/domains/improve/ports.ts'
import type { LoopReads, LoopStore } from '../../src/app/loops/stores.ts'
import { frictionPass, frictionSummary, type FrictionDeps } from '../../src/app/loops/friction.ts'
import { RETRO_TITLE, type RetroOutcomes } from '../../src/domains/improve/retro.ts'
import {
  ERRAND_REPEAT_MS,
  errandGroups,
  errandGroupText,
  type ReachedErrand,
} from '../../src/domains/improve/errand-repeats.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { err, ok } from '../../src/kernel/result.ts'

/** 40 Issues closed: well past the minimum sample, and `n / 40` is each count's rate. */
const CLOSED = 40

const count = (key: string, group: FrictionCount['group'], n: number, label = key, closed = CLOSED): FrictionCount => ({
  key,
  group,
  label,
  count: n,
  perIssue: closed === 0 ? null : n / closed,
  previous: null,
})

/** Every refusal of the counts was last seen at the pass's time: the recency rule files them, as its own tests below say. */
const SEEN_AT = new Date('2026-11-20T12:00:00Z')
const fresh = (counts: FrictionCount[]) => ({
  now: SEEN_AT,
  newest: new Map(counts.map((c): [string, Date] => [c.key, SEEN_AT])),
})
const over = (counts: FrictionCount[], closed = CLOSED) => patternsOver(counts, closed, fresh(counts))

test('aggregate keys and the decision_answered group are never findings', () => {
  expect(
    over([
      count('refusal:total', 'refusal', 50),
      count('ship_refused:total', 'refusal', 50),
      count('signal_held:total', 'signal', 50),
      count('decision_answered:owner', 'decision_answered', 50),
      count('decision_answered:judge', 'decision_answered', 50),
    ]),
  ).toEqual([])
})

test("the owner's answers that took the recommendation with no note give one finding, not two", () => {
  const rules = THRESHOLDS.friction.groups
  // over both rules: the touch's count and rate, and the ask's count
  const n = Math.max(rules.avoidable_touch.min, Math.ceil((rules.avoidable_touch.rate ?? 0) * CLOSED))
  expect(n).toBeGreaterThanOrEqual(rules.ask_unneeded.min)
  const counts = [
    count('touch:decision_answered', 'avoidable_touch', n),
    count('ask_unneeded:decision', 'ask_unneeded', n),
  ]
  expect(over(counts).map((p) => p.key)).toEqual(['ask_unneeded:decision'])
  // the ask's count holds every such answer, so its rule must never be the higher bar of the two
  expect(rules.ask_unneeded.rate).toBeNull()
  expect(rules.ask_unneeded.min).toBeLessThanOrEqual(rules.avoidable_touch.min)
})

test('a serious pattern is a finding by its count alone, at any sample', () => {
  const cases: [string, FrictionCount['group']][] = [
    ['stall:unreported', 'stall'],
    ['lead_gone', 'lead_gone'],
    ['undelivered_note', 'undelivered_note'],
  ]
  for (const [key, group] of cases) {
    const rule = THRESHOLDS.friction.groups[group as keyof typeof THRESHOLDS.friction.groups]
    expect(rule.rate).toBeNull()
    for (const closed of [0, 1, CLOSED]) {
      expect(over([count(key, group, rule.min, key, closed)], closed).map((p) => p.key)).toEqual([key])
      expect(over([count(key, group, rule.min - 1, key, closed)], closed)).toEqual([])
    }
  }
})

test('a rate-judged pattern needs its count, its rate and the minimum sample', () => {
  const cases: [string, FrictionCount['group']][] = [
    ['refusal:closed', 'refusal'],
    ['ship_refused:commit_not_on_base', 'refusal'],
    ['unreviewed_ship', 'unreviewed_ship'],
    ['unstated_acceptance', 'unstated_acceptance'],
    ['unproven_ci', 'unproven_ci'],
    ['regression', 'regression'],
    ['touch:woken', 'avoidable_touch'],
    ['signal_held:feedback', 'signal'],
  ]
  for (const [key, group] of cases) {
    const rule = THRESHOLDS.friction.groups[group as keyof typeof THRESHOLDS.friction.groups]
    if (rule.rate === null) throw new Error(`${group} has no rate`)
    const atRate = Math.ceil(rule.rate * CLOSED)
    const n = Math.max(rule.min, atRate)
    expect(
      over([count(key, group, n)]).map((p) => p.key),
      key,
    ).toEqual([key])
    // under the count, whatever the rate
    expect(over([count(key, group, rule.min - 1)]), key).toEqual([])
    // under the rate, whatever the count
    expect(over([count(key, group, rule.min + 1, key, 1000)], 1000), key).toEqual([])
    // under the minimum sample, a rate means nothing
    expect(over([count(key, group, 9, key, MIN_CLOSED - 1)], MIN_CLOSED - 1), key).toEqual([])
    expect(
      over([count(key, group, 9, key, MIN_CLOSED)], MIN_CLOSED).map((p) => p.key),
      key,
    ).toEqual([key])
  }
})

test('a regressed stall is judged by the regression rule: one Issue in twenty, from 3', () => {
  const key = 'stall:regressed'
  // 3 of 1310 closed: the week of 2026-11-20, weather
  expect(over([count(key, 'stall', 3, key, 1310)], 1310)).toEqual([])
  // 2 of 40 is under the count, 3 of 40 is over the rate
  expect(over([count(key, 'stall', 2, key, 40)], 40)).toEqual([])
  expect(over([count(key, 'stall', 3, key, 40)], 40).map((p) => p.key)).toEqual([key])
  // the same rule as the regression it is the stall of
  expect(THRESHOLDS.friction.keys[key]).toBe(THRESHOLDS.friction.groups.regression)
})

test('a block or a full window the steward ends itself is a finding by rate, not by count', () => {
  for (const key of ['stall:blocked', 'stall:wall']) {
    // 48 and 21 in a week of 1443 closed Issues: weather
    expect(over([count(key, 'stall', 48, key, 1443)], 1443), key).toEqual([])
    // one Issue's block loop, 77 of 1183 closed
    expect(
      over([count(key, 'stall', 77, key, 1183)], 1183).map((p) => p.key),
      key,
    ).toEqual([key])
    // 2 of 40 is under the count, 3 of 40 is over the rate
    expect(over([count(key, 'stall', 2)]), key).toEqual([])
    expect(
      over([count(key, 'stall', 3)]).map((p) => p.key),
      key,
    ).toEqual([key])
    // under the minimum sample a rate means nothing
    expect(over([count(key, 'stall', 9, key, MIN_CLOSED - 1)], MIN_CLOSED - 1), key).toEqual([])
  }
})

test('owner notes and cancels, the owner steering, need a far higher rate than another touch', () => {
  expect(over([count('touch:noted', 'avoidable_touch', 12)])).toEqual([]) // 0.30 per Issue closed
  expect(over([count('touch:cancelled', 'avoidable_touch', 12)])).toEqual([])
  expect(over([count('touch:woken', 'avoidable_touch', 12)]).map((p) => p.key)).toEqual(['touch:woken'])
  expect(over([count('touch:noted', 'avoidable_touch', 20)]).map((p) => p.key)).toEqual(['touch:noted'])
  expect(over([count('touch:cancelled', 'avoidable_touch', 16)]).map((p) => p.key)).toEqual(['touch:cancelled'])
})

test('a retired pattern, the review gate that is gone, is never a finding', () => {
  const key = 'ship_refused:review_gate_retired'
  expect(isRetired(key)).toBe(true)
  expect(isRetired('ship_refused:no_commit_named')).toBe(false)
  expect(over([count(key, 'refusal', 50)])).toEqual([])
  expect(over([count('ship_refused:no_commit_named', 'refusal', 50)])).toHaveLength(1)
})

test('patterns come most frequent first, ties by key', () => {
  const found = over([
    count('stall:unreported', 'stall', 2),
    count('regression', 'regression', 4),
    count('lead_gone', 'lead_gone', 2),
    count('undelivered_note', 'undelivered_note', 9),
  ])
  expect(found.map((p) => p.key)).toEqual(['undelivered_note', 'regression', 'lead_gone', 'stall:unreported'])
})

test('the budget files the first five and names the rest with their counts', () => {
  const many = Array.from({ length: 8 }, (_, i) => count(`stall:r${i}`, 'stall', 10 - i))
  const { file, overBudget } = withinBudget(over(many))
  expect(file).toHaveLength(MAX_SIGNALS_PER_PASS)
  expect(overBudget.map((p) => p.key)).toEqual(['stall:r5', 'stall:r6', 'stall:r7'])
  expect(named(overBudget)).toBe('stall:r5 (5), stall:r6 (4), stall:r7 (3)')
})

test('the title carries no count, so a repeat has the same fingerprint input', () => {
  const titles = [2, 7].flatMap((n) =>
    over([count('lead_gone', 'lead_gone', n, 'Leads that were lost')]).map(signalTitle),
  )
  expect(titles).toEqual(['Friction: Leads that were lost', 'Friction: Leads that were lost'])
})

const facts = {
  from: '2026-11-07T16:35:26.398Z',
  to: '2026-11-08T00:00:00.000Z',
  days: 7,
  since: '2026-11-07T16:35:26.398Z',
  issues: 10,
  closed: 8,
}

test('the text names window, import cut, count, rate, threshold, refs and the command', () => {
  const text = over([count('lead_gone', 'lead_gone', 3, 'Leads that were lost')])
    .map((p) => signalText(p, facts, ['issue_4', 'issue_2']))
    .join('')
  for (const part of [
    '2026-11-07T16:35',
    '2026-11-08',
    'cut at the counting epoch',
    'Count: 3',
    'per Issue closed',
    'closed: 8',
    'Threshold: 2 in the window',
    'issue_4, issue_2',
    'factory read friction --days 7',
  ]) {
    expect(text).toContain(part)
  }
  const rated = over([count('unreviewed_ship', 'unreviewed_ship', 12, 'Ships with no review of the change')])
    .map((p) => signalText(p, facts, []))
    .join('')
  expect(rated).toContain('Threshold: 3 in the window and 0.25 per Issue closed (judged from 10 closed)')
})

test('a pattern without Issues says so', () => {
  const note = over([count('undelivered_note', 'undelivered_note', 1, 'Notes that never reached the lead')])
    .map((p) => signalText(p, { ...facts, since: null }, []))
    .join('')
  expect(note).toContain('no Issue behind it')
  expect(note).not.toContain('cut at the counting epoch')
})

// ---- finders ------------------------------------------------------------------------------------------------------

const DAY = 86_400_000
const NO_JUDGMENTS: JudgmentsModel = {
  at: '',
  days: 30,
  window: { from: '', to: '' },
  since: null,
  findingShare: 0.2,
  findingMinAnswers: 10,
  judges: [],
}
const ledgerOf = (judge: JudgmentLedger['judge'], stood: number, didNotStand: number): JudgmentLedger => ({
  judge,
  label: 'The screen (quarantined signals)',
  rule: 'a dismissed signal came back within 14 days',
  answers: stood + didNotStand,
  decided: stood + didNotStand,
  stood,
  didNotStand,
  unknown: 0,
  share: stood + didNotStand === 0 ? null : didNotStand / (stood + didNotStand),
  newest: didNotStand
    ? [
        {
          at: '2026-11-15T10:00:00.000Z',
          issue: 'issue_7',
          subject: 'Which logger?',
          answer: 'Use pino',
          outcome: 'overruled',
        },
      ]
    : [],
})
const passNow = new Date('2026-11-20T12:00:00Z')

function frictionWorld(
  classes: Record<string, FinderIssue[]>,
  failRetro = false,
  extra: {
    last?: Date | null
    closed?: number
    outcomes?: RetroOutcomes
    retroFiled?: Date | null
    closedFindings?: ClosedFinding[]
    retroFindings?: ClosedFinding[]
    retroFigures?: (key: string) => number | null
    counts?: FrictionCount[]
    kpis?: () => Promise<KpiReading[]>
    judgments?: () => Promise<JudgmentsModel>
    since?: string | null
    errands?: () => Promise<ReachedErrand[]>
    refusalsNewest?: Map<string, Date>
  } = {},
) {
  const recorded: { issue: string; class: string; key: string; figure: number | null }[] = []
  const verdicts: Judged[] = []
  const records: FrictionPassRecord[] = []
  const loops = {
    lastFrictionPassAt: async () => extra.last ?? null,
    recordFrictionPass: async (r: FrictionPassRecord) => void records.push(r),
    recordFinding: async (f: { issue: string; class: string; key: string; figure: number | null }) => {
      if (!recorded.some((r) => r.issue === f.issue)) recorded.push(f)
    },
    recordVerdicts: async (rows: readonly Judged[]) => void verdicts.push(...rows),
  } as unknown as LoopStore
  const loopReads = {
    classIssues: async () => classes,
    closedFindings: async (loop: string) =>
      loop === 'retro' ? (extra.retroFindings ?? []) : (extra.closedFindings ?? []),
  } as unknown as LoopReads
  let filed = 0
  const bodies: SignalRequest[] = []
  const finds: LoopFinding[] = []
  const deps: FrictionDeps = {
    uow: { run: async (work) => work({ loops, loopReads }), inTransaction: () => false },
    clock: { now: () => passNow },
    ids: sequentialIds(),
    friction: async () => ({
      at: passNow.toISOString(),
      days: 7,
      window: { from: new Date(passNow.getTime() - 7 * DAY).toISOString(), to: passNow.toISOString() },
      since: extra.since ?? null,
      issues: 40,
      closed: 40,
      counts: extra.counts ?? [count('lead_gone', 'lead_gone', 9), count('regression', 'regression', 9)],
    }),
    kpis: extra.kpis ?? (async () => []),
    judgments: extra.judgments ?? (async () => ({ ...NO_JUDGMENTS, at: passNow.toISOString() })),
    errands: extra.errands ?? (async () => []),
    evidence: async () => ({}),
    refusalsNewest: async () => extra.refusalsNewest ?? new Map(),
    closedSince: async () => extra.closed ?? 0,
    retroFiledAt: async () => extra.retroFiled ?? null,
    retroOutcomes: async () => extra.outcomes ?? { days: 7, signals: 0, shipped: 0, done: 0, dropped: 0, open: 0 },
    retroFigures: async () => extra.retroFigures ?? (() => null),
    file: async (body, finding) => {
      bodies.push(body)
      finds.push(finding)
      if (failRetro && body.title === RETRO_TITLE) return err({ kind: 'unreadable', detail: 'intake is down' }) as never
      return ok({ outcome: 'filed', detail: 'new', issue: `issue_${++filed}`, signal: null, reason: null }) as never
    },
  }
  return { deps, recorded, records, bodies, finds, verdicts }
}

const noisyFriction = (): FinderIssue[] =>
  Array.from({ length: 5 }, (_, i) => ({
    issue: `issue_${i + 100}`,
    filedAt: new Date(passNow.getTime() - (40 - i) * DAY),
    closedAt: new Date(passNow.getTime() - (2 + i) * DAY),
    verdict: null,
    repo: 'software-factory',
    keys: [],
    outcome: 'dropped' as const,
  }))

/** The text of the retro signal a pass filed: the reading list is in it. */
const retroTextOf = (w: { bodies: SignalRequest[] }): string =>
  w.bodies.find((b) => b.title === RETRO_TITLE)?.text ?? ''

test('a pass files no signal for a pattern, a muted finder included: the counts over their line are the retro reading list', async () => {
  const w = frictionWorld({ lead_gone: noisyFriction() })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(w.records[0]?.filed).toEqual([])
  expect(w.records[0]?.overBudget).toEqual([])
  expect(w.recorded).toEqual([])
  expect(w.bodies.filter((b) => b.title !== RETRO_TITLE)).toEqual([])
  expect(retroTextOf(w)).toContain('[lead_gone]')
  expect(retroTextOf(w)).toContain('[regression]')
})

test('an API refusal pattern over its threshold files only while its newest refusal is recent', () => {
  const key = 'api_refused:read.overview:401'
  const counts = [count(key, 'api_refused', 133)]
  const hoursAgo = (hours: number) => new Date(SEEN_AT.getTime() - hours * 3_600_000)
  const judged = (at: Date | null) =>
    patternsOver(counts, CLOSED, { now: SEEN_AT, newest: at === null ? new Map() : new Map([[key, at]]) }).map(
      (p) => p.key,
    )
  // the cause went 36 hours ago: the week still holds 133 refusals, none of them recent
  expect(judged(hoursAgo(36))).toEqual([])
  // it still occurs: a refusal within the bound files as before, the bound itself included
  expect(judged(hoursAgo(1))).toEqual([key])
  expect(judged(hoursAgo(24))).toEqual([key])
  // no refusal known for the key is no recent refusal
  expect(judged(null)).toEqual([])
})

test('a refusal pattern whose newest refusal is older than the bound files no signal; a recent one files as before', async () => {
  const key = 'api_refused:issue.list:422'
  const counts = [count(key, 'api_refused', 12)]
  const stale = frictionWorld({}, false, {
    counts,
    refusalsNewest: new Map([[key, new Date(passNow.getTime() - 36 * 3_600_000)]]),
  })
  expect((await frictionPass(stale.deps)).ok).toBe(true)
  expect(stale.records[0]?.filed).toEqual([])
  expect(stale.bodies.filter((b) => b.title !== RETRO_TITLE)).toEqual([])
  expect(retroTextOf(stale)).not.toContain(key)

  const live = frictionWorld({}, false, {
    counts,
    refusalsNewest: new Map([[key, new Date(passNow.getTime() - 3_600_000)]]),
  })
  expect((await frictionPass(live.deps)).ok).toBe(true)
  expect(retroTextOf(live)).toContain(`[${key}]`)
})

test('a failed refusal-time read files every other pattern, no API refusal pattern, and names the failure', async () => {
  const key = 'api_refused:issue.list:422'
  const w = frictionWorld({}, false, { counts: [count(key, 'api_refused', 12), count('regression', 'regression', 9)] })
  w.deps.refusalsNewest = async () => {
    throw new Error('database is down')
  }
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(retroTextOf(w)).toContain('[regression]')
  expect(retroTextOf(w)).not.toContain(key)
  expect(w.records[0]?.failed.map((f) => f.key)).toEqual(['refusals'])
})

test('a closed API refusal finding is judged on its count while a refusal is recent, and unmeasured once none is', async () => {
  const key = 'api_refused:issue.list:422'
  const closed = {
    issue: 'issue_9',
    loop: 'friction' as const,
    repo: 'software-factory',
    key,
    figure: 12,
    verdict: null,
    outcome: 'done' as const,
    filedAt: new Date(passNow.getTime() - 12 * DAY),
    closedAt: new Date(passNow.getTime() - 8 * DAY),
  }
  const stopped = frictionWorld({}, false, {
    counts: [count(key, 'api_refused', 12)],
    closedFindings: [closed],
    refusalsNewest: new Map([[key, new Date(passNow.getTime() - 36 * 3_600_000)]]),
  })
  expect((await frictionPass(stopped.deps)).ok).toBe(true)
  expect(stopped.verdicts).toMatchObject([{ issue: 'issue_9', key, verdict: 'unmeasured' }])

  const live = frictionWorld({}, false, {
    counts: [count(key, 'api_refused', 12)],
    closedFindings: [closed],
    refusalsNewest: new Map([[key, new Date(passNow.getTime() - 3_600_000)]]),
  })
  expect((await frictionPass(live.deps)).ok).toBe(true)
  expect(live.verdicts).toMatchObject([{ issue: 'issue_9', key, verdict: 'flat' }])
})

test('with no history nothing is filed but the retro, and every count over its line is on its reading list', async () => {
  const w = frictionWorld({})
  const pass = await frictionPass(w.deps)
  expect(w.records[0]?.filed).toEqual([])
  expect(w.recorded).toEqual([])
  expect(pass.ok && pass.value.due && pass.value.reading).toBe(2)
  expect(retroTextOf(w)).toContain('Reading list: the friction pass counts and files nothing of its own')
})

test('every pass files the weekly retro signal once, and a failure to file it never stops the pass', async () => {
  const w = frictionWorld({})
  const pass = await frictionPass(w.deps)
  const retro = w.bodies.filter((b) => b.title === RETRO_TITLE)
  expect(retro).toHaveLength(1)
  expect(retro[0]).toMatchObject({ from: 'agent:software-factory', repo: 'software-factory', kind: 'request' })
  expect(retro[0]?.text).toContain('factory retro --days 7')
  expect(retro[0]?.text).toContain('--subject <figure key> --figure <its value now> --direction <up|down>')
  expect(retro[0]?.text).not.toContain('Retro:')
  // part 2c, after 2b and before the ledger: the build speed, its two figures and the guard that keeps the coverage
  const text = retro[0]?.text ?? ''
  expect(text.indexOf('2b. Capacity')).toBeLessThan(text.indexOf('2c. Build speed'))
  expect(text.indexOf('2c. Build speed')).toBeLessThan(text.indexOf('3. The ledger'))
  expect(text).toContain('--subject check_minutes_per_issue')
  expect(text).toContain('--subject ci_p50_minutes')
  expect(text).toContain('`build.repos`')
  expect(text).toContain('same coverage of what ships')
  expect(pass.ok && pass.value.due && frictionSummary(pass.value)).toContain('retro filed (new)')

  const down = frictionWorld({}, true)
  const failed = await frictionPass(down.deps)
  expect(failed.ok).toBe(true)
  expect(down.records).toHaveLength(1)
  expect(down.records[0]?.filed).toEqual([])
  expect(failed.ok && failed.value.due && frictionSummary(failed.value)).toContain(
    'retro not filed: unreadable: intake is down',
  )
})

// ---- the pace: a day, or 200 closed Issues ---------------------------------------------------------------------------------

const HOUR = 3_600_000

test('a pass is not due within a day while fewer than 200 Issues closed, and then not read as a pass', async () => {
  const w = frictionWorld({}, false, { last: new Date(passNow.getTime() - 3 * HOUR), closed: 199 })
  const pass = await frictionPass(w.deps)
  expect(pass).toMatchObject({ ok: true, value: { due: false } })
  expect(w.records).toHaveLength(0)
  expect(w.bodies).toHaveLength(0)
})

test('200 Issues closed since the last pass make one due within the day, and the budget still holds', async () => {
  const w = frictionWorld({}, false, { last: new Date(passNow.getTime() - 3 * HOUR), closed: 200 })
  const pass = await frictionPass(w.deps)
  expect(pass).toMatchObject({ ok: true, value: { due: true, trigger: 'volume' } })
  expect(w.records).toHaveLength(1)
  expect(w.records[0]?.filed.length).toBeLessThanOrEqual(MAX_SIGNALS_PER_PASS)
  expect(pass.ok && pass.value.due && frictionSummary(pass.value)).toContain('volume pass: filed 0 Errand signal(s)')
})

test('a day since the last pass makes one due on the clock, however few Issues closed', async () => {
  const w = frictionWorld({}, false, { last: new Date(passNow.getTime() - 25 * HOUR), closed: 3 })
  expect(await frictionPass(w.deps)).toMatchObject({ ok: true, value: { due: true, trigger: 'day' } })
})

test('the retro signal says what the earlier retros’ signals led to', async () => {
  const w = frictionWorld({}, false, {
    outcomes: { days: 7, signals: 6, shipped: 3, done: 1, dropped: 1, open: 0 },
  })
  await frictionPass(w.deps)
  const text = w.bodies.find((b) => b.title === RETRO_TITLE)?.text ?? ''
  expect(text).toContain(
    'Verified: the retros of the last 7 days filed 6 finding(s): 3 shipped, 1 closed done without a ship, 1 dropped or cancelled, 0 still open, 1 reached no Issue.',
  )
  const quiet = frictionWorld({})
  await frictionPass(quiet.deps)
  expect(quiet.bodies.find((b) => b.title === RETRO_TITLE)?.text).not.toContain('Verified:')
})

test('the retro asks the Report to open with the three largest sources of waste, by hours', async () => {
  const w = frictionWorld({})
  await frictionPass(w.deps)
  const text = w.bodies.find((b) => b.title === RETRO_TITLE)?.text ?? ''
  expect(text).toContain('0. The three largest sources of waste')
  expect(text.indexOf('0. The three')).toBeLessThan(text.indexOf('1. The numbers'))
})

// ---- the week: a pattern and the retro are filed once per window ------------------------------------------------------------

test('only the retro asks intake for anything when no Errand repeats: it asks for no window of its own', async () => {
  const w = frictionWorld({})
  await frictionPass(w.deps)
  expect(w.finds).toHaveLength(1)
  expect(w.finds[0]).toMatchObject({ loop: 'friction', class: 'retro', subject: 'retro' })
  expect(w.finds[0]?.repeatWindowMs).toBeUndefined()
})

test('two passes a day apart file no signal of a pattern, and the retro is filed once in 7 days', async () => {
  // the first pass files the retro; the intake record of it is what `retroFiledAt` reads
  const first = frictionWorld({})
  await frictionPass(first.deps)
  expect(first.bodies.map((b) => b.title)).toEqual([RETRO_TITLE])

  const second = frictionWorld({}, false, {
    last: new Date(passNow.getTime() - 25 * HOUR),
    retroFiled: new Date(passNow.getTime() - 25 * HOUR),
  })
  await frictionPass(second.deps)
  expect(second.bodies).toEqual([])
  expect(second.records[0]?.filed).toEqual([])

  const week = frictionWorld({}, false, {
    last: new Date(passNow.getTime() - 25 * HOUR),
    retroFiled: new Date(passNow.getTime() - 7 * DAY),
  })
  await frictionPass(week.deps)
  expect(week.bodies.map((b) => b.title)).toEqual([RETRO_TITLE])
})

test('the retro is filed when none was filed in the last 7 days, and not before', async () => {
  const recent = frictionWorld({}, false, { retroFiled: new Date(passNow.getTime() - 6 * DAY) })
  const pass = await frictionPass(recent.deps)
  expect(recent.bodies.filter((b) => b.title === RETRO_TITLE)).toHaveLength(0)
  expect(recent.records[0]?.filed).toEqual([])
  expect(pass.ok && pass.value.due && frictionSummary(pass.value)).toContain('retro not due (filed 2026-11-14')

  const old = frictionWorld({}, false, { retroFiled: new Date(passNow.getTime() - 7 * DAY) })
  await frictionPass(old.deps)
  expect(old.bodies.filter((b) => b.title === RETRO_TITLE)).toHaveLength(1)
})

test('a retro whose last filing cannot be read is named and not filed, and the pass goes on', async () => {
  const w = frictionWorld({})
  w.deps.retroFiledAt = async () => {
    throw new Error('no table')
  }
  const pass = await frictionPass(w.deps)
  expect(w.bodies.filter((b) => b.title === RETRO_TITLE)).toHaveLength(0)
  expect(w.records).toHaveLength(1)
  expect(pass.ok && pass.value.due && frictionSummary(pass.value)).toContain(
    'retro not filed: the last retro could not be read',
  )
})

// ---- the ledger -------------------------------------------------------------------------------------------------------------

const closedFinding = (over: Partial<ClosedFinding> = {}): ClosedFinding => ({
  issue: 'issue_7',
  loop: 'friction',
  repo: 'software-factory',
  key: 'regression',
  figure: 12,
  verdict: null,
  outcome: 'done',
  filedAt: new Date(passNow.getTime() - 14 * DAY),
  closedAt: new Date(passNow.getTime() - 8 * DAY),
  ...over,
})

test('a closed friction finding of an earlier pass is still judged: 9 after a count of 12 is moved', async () => {
  const next = frictionWorld({}, false, {
    counts: [count('regression', 'regression', 9)],
    closedFindings: [closedFinding()],
  })
  expect((await frictionPass(next.deps)).ok).toBe(true)
  expect(next.verdicts).toEqual([{ issue: 'issue_7', key: 'regression', verdict: 'moved', measured: 9 }])
  expect(next.recorded).toEqual([])
})

test('a pattern no longer counted is at 0, a count that did not fall is flat or worse, noise is unmeasured, and a read verdict is kept', async () => {
  const w = frictionWorld({}, false, {
    counts: [count('regression', 'regression', 9)],
    closedFindings: [
      closedFinding({ issue: 'issue_1', key: 'gone', figure: 5 }),
      closedFinding({ issue: 'issue_2', key: 'regression', figure: 9 }),
      closedFinding({ issue: 'issue_3', key: 'worse', figure: 4 }),
      closedFinding({ issue: 'issue_4', key: 'noise', outcome: 'dropped' }),
      closedFinding({ issue: 'issue_5', key: 'kept', verdict: 'moved' }),
    ],
  })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(w.verdicts).toEqual([
    { issue: 'issue_1', key: 'gone', verdict: 'moved', measured: 0 },
    { issue: 'issue_2', key: 'regression', verdict: 'flat', measured: 9 },
    { issue: 'issue_3', key: 'worse', verdict: 'moved', measured: 0 },
    { issue: 'issue_4', key: 'noise', verdict: 'unmeasured', measured: null },
  ])
})

test('a closed retro finding is read again 7 days after it closed, by the figure its subject names, in its direction', async () => {
  const retro = (issue: string, key: string, over: Partial<ClosedFinding> = {}): ClosedFinding => ({
    issue,
    loop: 'retro',
    repo: 'software-factory',
    key,
    figure: 10,
    direction: 'down',
    verdict: null,
    outcome: 'done',
    filedAt: new Date(passNow.getTime() - 20 * DAY),
    closedAt: new Date(passNow.getTime() - 8 * DAY),
    ...over,
  })
  const w = frictionWorld({}, false, {
    retroFindings: [
      retro('issue_1', 'cycle_p50'),
      retro('issue_2', 'check_minutes_per_issue', { figure: 20 }),
      retro('issue_3', 'closed_per_day', { figure: 4, direction: 'up' }),
      retro('issue_4', 'regression:stalls', { figure: null }),
      retro('issue_5', 'cycle_p50', { closedAt: new Date(passNow.getTime() - 3 * DAY) }),
      retro('issue_6', 'act:needs_him', { figure: 2 }),
    ],
    retroFigures: (key) =>
      ({ cycle_p50: 7, check_minutes_per_issue: 19, closed_per_day: 6, 'act:needs_him': 1 })[key] ?? null,
  })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(w.verdicts).toEqual([
    { issue: 'issue_1', key: 'cycle_p50', verdict: 'moved', measured: 7 },
    { issue: 'issue_2', key: 'check_minutes_per_issue', verdict: 'flat', measured: 19 },
    { issue: 'issue_3', key: 'closed_per_day', verdict: 'moved', measured: 6 },
    { issue: 'issue_4', key: 'regression:stalls', verdict: 'unmeasured', measured: null },
    { issue: 'issue_6', key: 'act:needs_him', verdict: 'moved', measured: 1 },
  ])
})

test('a closed retro finding waits for the next pass when the figures could not be read', async () => {
  const w = frictionWorld({}, false, {
    retroFindings: [
      {
        issue: 'issue_1',
        loop: 'retro',
        repo: 'software-factory',
        key: 'cycle_p50',
        figure: 10,
        verdict: null,
        outcome: 'done',
        filedAt: new Date(passNow.getTime() - 20 * DAY),
        closedAt: new Date(passNow.getTime() - 8 * DAY),
      },
    ],
  })
  w.deps.retroFigures = async () => {
    throw new Error('statement timeout')
  }
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(w.verdicts).toEqual([])
})

const TOUCH_TARGET = { kind: 'at_most', min: null, max: 0.07 } as const

/** The owner’s acts above a target: notes are the largest kind, then cancels. */
const touchesOver = (value = 0.12): KpiReading => ({
  key: 'owner_acts',
  label: 'Avoidable touches per Issue',
  value,
  unit: 'per_issue',
  n: 200,
  count: Math.round(value * 200),
  measured: true,
  target: TOUCH_TARGET,
  parts: [
    { key: 'touch:cancelled', label: 'Issues the owner cancelled', value: 0.03, unit: 'per_issue' },
    { key: 'touch:noted', label: 'Notes the owner sent to a lead', value: 0.08, unit: 'per_issue' },
    {
      key: 'touch:decision_answered',
      label: 'Decisions the owner answered with the recommendation and no note',
      value: 0.01,
      unit: 'per_issue',
    },
  ],
})

test('a KPI off its target over a whole window is a finding that names its largest part', () => {
  const [pattern, ...rest] = kpisOffTarget([touchesOver()], { whole: true })
  expect(rest).toEqual([])
  expect(pattern?.key).toBe('kpi:owner_acts')
  expect(pattern?.group).toBe('kpi')
  expect(pattern?.label).toContain('Notes the owner sent to a lead')
  expect(pattern?.kpi?.largest?.key).toBe('touch:noted')
  // the figure is read so that lower is better: an at_most KPI's own value
  expect(pattern?.count).toBeCloseTo(0.12)
})

test('the largest part of a KPI of shares is the one with the most answers, not the highest share of a small group', () => {
  const asks: KpiReading = {
    key: 'errands_reached',
    label: 'Errands that took the owner per day',
    value: 0.42,
    unit: 'share',
    n: 85,
    count: 36,
    measured: true,
    target: { kind: 'at_most', min: null, max: 0.2 },
    parts: [
      { key: 'kind:spec', label: 'Spec verdicts that changed nothing', value: 0.42, unit: 'share' },
      {
        key: 'source:filer',
        label: 'Specs the filer made owed that changed nothing',
        value: 27 / 65,
        unit: 'share',
        count: 27,
        n: 65,
      },
      {
        key: 'source:lead',
        label: 'Specs a lead judged due that changed nothing',
        value: 0.5,
        unit: 'share',
        count: 1,
        n: 2,
      },
    ],
  }
  const [pattern] = kpisOffTarget([asks], { whole: true })
  expect(pattern?.kpi?.largest?.key).toBe('source:filer')
})

test('a KPI on its target, unmeasured, with no number yet, or over a window the epoch cut is no finding', () => {
  const target = TOUCH_TARGET.max
  expect(kpisOffTarget([touchesOver(target)], { whole: true })).toEqual([])
  expect(kpisOffTarget([{ ...touchesOver(), measured: false, value: null }], { whole: true })).toEqual([])
  expect(kpisOffTarget([touchesOver()], { whole: false })).toEqual([])
  // three Issues are no sample for a rate: no friction rate is judged under ten either
  expect(kpisOffTarget([{ ...touchesOver(), n: 3 }], { whole: true })).toEqual([])
  const errands: KpiReading = {
    key: 'errands_reached',
    label: 'Errands that took the owner per day',
    value: 40,
    unit: 'per_100_issues',
    n: 100,
    count: 40,
    measured: true,
    target: { kind: 'trend', min: null, max: null },
    parts: [],
  }
  expect(kpisOffTarget([errands], { whole: true })).toEqual([])
})

test('a higher-is-better KPI under its target is a finding judged by its shortfall', () => {
  const passes: KpiReading = {
    key: 'first_verification_passes',
    label: 'First verification passes',
    value: 0.8,
    unit: 'share',
    n: 50,
    count: 40,
    measured: true,
    target: THRESHOLDS.kpis.first_verification_passes,
    parts: [
      { key: 'ci', label: 'Regressed: CI', value: 0.15, unit: 'share', count: 6, n: 50 },
      // what the passes proved is no cause of the miss, however many they are
      { key: 'proof:verify', label: 'Pass proof: verify', value: 0.9, unit: 'share', count: 40, n: 44 },
    ],
  }
  const [pattern] = kpisOffTarget([passes], { whole: true })
  expect(pattern?.kpi?.largest?.key).toBe('ci')
  expect(pattern?.key).toBe('kpi:first_verification_passes')
  expect(pattern?.count).toBeCloseTo(0.2)
})

test('with the owner’s acts above their target for a whole window the reading list names the largest touch kind', async () => {
  const w = frictionWorld({}, false, { counts: [], kpis: async () => [touchesOver()] })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(w.records[0]?.filed).toEqual([])
  expect(w.bodies.filter((b) => b.title !== RETRO_TITLE)).toEqual([])
  const text = retroTextOf(w)
  expect(text).toContain('[kpi:owner_acts]')
  expect(text).toContain('largest part: Notes the owner sent to a lead (touch:noted)')
  expect(text).toContain('target at most 0.07')
})

test('a judge whose answers did not stand over 0.2 of ten decided ones is on the reading list once', async () => {
  const w = frictionWorld({}, false, {
    counts: [],
    judgments: async () => ({
      ...NO_JUDGMENTS,
      judges: [ledgerOf('screen', 7, 3), ledgerOf('steward', 8, 2), ledgerOf('triage', 4, 3)],
    }),
  })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  // 0.3 over ten is on the list; 0.2 exactly and seven decided answers are not
  expect(w.records[0]?.filed).toEqual([])
  const text = retroTextOf(w)
  expect(text).toContain('The screen (quarantined signals)')
  expect(text).toContain('[judge:screen]')
  expect(text).not.toContain('[judge:steward]')
  expect(text).not.toContain('[judge:triage]')
  expect(text).toContain('3 of 10 decided answers did not stand (30%)')
})

test('a failed ledger read is named while the counts stay on the reading list', async () => {
  const w = frictionWorld({}, false, {
    judgments: async () => {
      throw new Error('statement timeout')
    },
  })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(retroTextOf(w)).toContain('[lead_gone]')
  expect(retroTextOf(w)).toContain('[regression]')
  expect(w.records[0]?.failed).toEqual([
    { key: 'judge', reason: 'the judge ledger could not be read: Error: statement timeout' },
  ])
})

test('a window the epoch cut judges no KPI, and a failed KPI read is named while the counts stay on the reading list', async () => {
  const cut = frictionWorld({}, false, {
    counts: [],
    kpis: async () => [touchesOver()],
    since: '2026-11-15T00:00:00.000Z',
  })
  await frictionPass(cut.deps)
  expect(cut.records[0]?.filed).toEqual([])
  expect(retroTextOf(cut)).not.toContain('[kpi:owner_acts]')

  const failing = frictionWorld({}, false, {
    kpis: async () => {
      throw new Error('statement timeout')
    },
  })
  expect((await frictionPass(failing.deps)).ok).toBe(true)
  expect(retroTextOf(failing)).toContain('[lead_gone]')
  expect(retroTextOf(failing)).toContain('[regression]')
  expect(failing.records[0]?.failed).toEqual([
    { key: 'kpi', reason: 'the KPIs could not be read: Error: statement timeout' },
  ])
})

test('a closed KPI finding waits for the next pass when the KPIs could not be read', async () => {
  const w = frictionWorld({}, false, {
    counts: [],
    kpis: async () => {
      throw new Error('statement timeout')
    },
    closedFindings: [
      {
        issue: 'issue_7',
        loop: 'friction',
        repo: 'software-factory',
        key: 'kpi:owner_acts',
        figure: 0.12,
        verdict: null,
        outcome: 'done',
        filedAt: new Date(passNow.getTime() - 9 * DAY),
        closedAt: new Date(passNow.getTime() - 2 * DAY),
      },
    ],
  })
  await frictionPass(w.deps)
  expect(w.verdicts).toEqual([])
})

test('a closed KPI finding is judged against the KPI now, and one with no figure now is unmeasured', async () => {
  const closed = (issue: string, key: string): ClosedFinding => ({
    issue,
    loop: 'friction',
    repo: 'software-factory',
    key,
    figure: 0.12,
    verdict: null,
    outcome: 'done',
    filedAt: new Date(passNow.getTime() - 14 * DAY),
    closedAt: new Date(passNow.getTime() - 8 * DAY),
  })
  const w = frictionWorld({}, false, {
    counts: [],
    kpis: async () => [touchesOver(0.05)],
    closedFindings: [closed('issue_7', 'kpi:owner_acts'), closed('issue_8', 'kpi:cycle_p50')],
  })
  await frictionPass(w.deps)
  expect(w.verdicts).toEqual([
    { issue: 'issue_7', key: 'kpi:owner_acts', verdict: 'moved', measured: 0.05 },
    { issue: 'issue_8', key: 'kpi:cycle_p50', verdict: 'unmeasured', measured: null },
  ])
})

// ---- the errand finder --------------------------------------------------------------------------------------------

let errandSeq = 0
const errand = (daysAgo: number, over: Partial<ReachedErrand> = {}): ReachedErrand => ({
  id: `errand_${++errandSeq}`,
  summary: 'Unlock the service after the deploy',
  matchKey: 'need:vps:unlock-service',
  repo: 'vps',
  open: true,
  raisedAt: new Date(passNow.getTime() - daysAgo * DAY),
  reachedAt: new Date(passNow.getTime() - daysAgo * DAY),
  closedKind: 'done',
  closedBy: 'owner',
  doneNote: 'unlocked',
  ...over,
})

const HOUR_AGO = 1 / 24
const MINUTE_AGO = HOUR_AGO / 60

test('Errands raised within an hour of the one before are one time: one episode files nothing', async () => {
  for (const errands of [
    [errand(1), errand(1 - 2 * MINUTE_AGO)],
    [errand(1), errand(1 - HOUR_AGO)],
    // each is measured from the one before it, not from the first
    [errand(1), errand(1 - 0.8 * HOUR_AGO), errand(1 - 1.6 * HOUR_AGO)],
  ]) {
    const w = frictionWorld({}, false, { counts: [], errands: async () => errands })
    await frictionPass(w.deps)
    expect(w.finds.filter((f) => f.class === 'errand')).toEqual([])
  }
})

test('two Errands 9 hours apart file one finding', async () => {
  const w = frictionWorld({}, false, { counts: [], errands: async () => [errand(1), errand(1 - 9 * HOUR_AGO)] })
  await frictionPass(w.deps)
  expect(w.finds.filter((f) => f.class === 'errand')).toHaveLength(1)
})

test('two Errands a minute apart and one a day later file one finding that counts two times and names all three', async () => {
  const errands = [errand(2), errand(2 - MINUTE_AGO), errand(1)]
  const w = frictionWorld({}, false, { counts: [], errands: async () => errands })
  await frictionPass(w.deps)
  expect(w.finds.filter((f) => f.class === 'errand')).toHaveLength(1)
  expect(w.records[0]?.filed.map((f) => f.count)).toEqual([2])
  const text = w.bodies.find((b) => b.title.startsWith('End the need'))?.text ?? ''
  expect(text).toContain('reached the owner 2 times')
  expect(text).toContain('within an hour')
  for (const e of errands) expect(text).toContain(e.id)
})

test('two Errands of one match key in 14 days are one group; one Errand, an old one and another key are not', () => {
  const groups = errandGroups(
    [errand(1), errand(3), errand(2, { matchKey: 'need:vps:other', summary: 'Other' }), errand(15), errand(20)],
    passNow,
    groupKeyOf,
  )
  expect(groups.map((g) => [g.key, g.errands.length, g.repo])).toEqual([['need:vps:unlock-service', 2, 'vps']])
  // oldest first
  const times = groups[0]?.errands.map((e) => e.reachedAt.getTime()) ?? []
  expect(times).toEqual(times.toSorted((a, b) => a - b))
  expect(errandGroups([errand(1)], passNow, groupKeyOf)).toEqual([])
})

test('an Errand with no match key groups by its repo and normalised summary; one that says nothing is left out', () => {
  const bare = (daysAgo: number, summary: string, repo: string | null) =>
    errand(daysAgo, { matchKey: null, summary, repo })
  const groups = errandGroups(
    [
      bare(1, 'Copy the files!', 'vps'),
      bare(2, 'copy the files', 'vps'),
      bare(3, 'copy the files', 'other'),
      bare(1, '!!!', 'vps'),
      bare(2, '!!!', 'vps'),
    ],
    passNow,
    groupKeyOf,
  )
  expect(groups).toHaveLength(1)
  expect(groups[0]?.errands).toHaveLength(2)
  expect(groups[0]?.key).toBe(groupKeyOf({ matchKey: null, repo: 'vps', summary: 'copy the files' }) ?? '')
})

test('a group is filed on the open repo its key names; everything else in dotfiles', () => {
  const repoOf = (errands: ReachedErrand[]) => errandGroups(errands, passNow, groupKeyOf)[0]?.repo
  // a need key names its repo, whichever Errands came first or last
  expect(repoOf([errand(1), errand(2)])).toBe('vps')
  // a work or unknown repo, whose words stay there
  expect(repoOf([errand(1, { open: false }), errand(2, { open: false })])).toBe('dotfiles')
  // a command is the same everywhere: its group does not move with the Errands in the window
  const cmd = (daysAgo: number, repo: string | null) => errand(daysAgo, { matchKey: 'cmd:0123456789abcdef', repo })
  for (const repos of [
    ['a', 'a'],
    ['b', 'a'],
    ['b', 'b', 'a'],
  ])
    expect(repoOf(repos.map((repo, i) => cmd(i + 1, repo)))).toBe('dotfiles')
  // no Issue raised it
  expect(repoOf([errand(1, { repo: null, open: false }), errand(2, { repo: null, open: false })])).toBe('dotfiles')
})

test('two reached Errands file one Issue, named for the newest, with both as evidence and how each closed', async () => {
  const older = errand(3, {
    summary: 'Unlock it (first)',
    closedKind: 'not_needed',
    closedBy: 'orchestrator',
    doneNote: null,
  })
  const newer = errand(1, { summary: 'Unlock it', closedKind: null, closedBy: null, doneNote: null })
  const w = frictionWorld({}, false, { counts: [], errands: async () => [older, newer] })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  const body = w.bodies.find((b) => b.title.startsWith('End the need for hands'))
  expect(body).toMatchObject({
    title: 'End the need for hands: Unlock it',
    repo: 'vps',
    from: 'agent:software-factory',
  })
  for (const part of ['Unlock it (first)', 'closed not needed by orchestrator', 'still open', 'no person is needed'])
    expect(body?.text).toContain(part)
  const find = w.finds.find((f) => f.subject.startsWith('errand:'))
  expect(find).toMatchObject({ loop: 'friction', class: 'errand', repeatWindowMs: ERRAND_REPEAT_MS })
  expect(w.records[0]?.filed.map((f) => f.key)).toEqual([find?.subject ?? ''])
  expect(w.recorded.map((r) => [r.class, r.key])).toEqual([['errand', find?.subject ?? '']])
})

test('a third Errand is the same finding under the same key: intake notes it on the open Issue', async () => {
  const two = [errand(3), errand(1)]
  const three = [...two, errand(0.5)]
  const a = frictionWorld({}, false, { counts: [], errands: async () => two })
  const b = frictionWorld({}, false, { counts: [], errands: async () => three })
  await frictionPass(a.deps)
  await frictionPass(b.deps)
  const [first] = a.finds.filter((f) => f.class === 'errand')
  const [second] = b.finds.filter((f) => f.class === 'errand')
  expect(second?.subject).toBe(first?.subject ?? 'x')
  expect(b.bodies.find((x) => x.title.startsWith('End the need'))?.text).toContain('3 times')
})

test('a replayed pass says the same words, so intake notes nothing twice', async () => {
  const errands = [errand(3), errand(1)]
  const texts: string[] = []
  for (let i = 0; i < 2; i++) {
    const w = frictionWorld({}, false, { counts: [], errands: async () => errands })
    await frictionPass(w.deps)
    texts.push(w.bodies.find((b) => b.title.startsWith('End the need'))?.text ?? '')
  }
  expect(texts[0]).not.toBe('')
  expect(texts[1]).toBe(texts[0])
})

test('two Errands with no repo file in dotfiles; one Errand files nothing', async () => {
  const w = frictionWorld({}, false, {
    counts: [],
    errands: async () => [errand(2, { repo: null, matchKey: null }), errand(1, { repo: null, matchKey: null })],
  })
  await frictionPass(w.deps)
  expect(w.bodies.find((b) => b.title.startsWith('End the need'))).toMatchObject({ repo: 'dotfiles' })
  const one = frictionWorld({}, false, { counts: [], errands: async () => [errand(1)] })
  await frictionPass(one.deps)
  expect(one.bodies.some((b) => b.title.startsWith('End the need'))).toBe(false)
})

test('an unreadable Errand table is named in the record and the rest of the pass stands', async () => {
  const w = frictionWorld({}, false, {
    errands: async () => {
      throw new Error('db down')
    },
  })
  expect((await frictionPass(w.deps)).ok).toBe(true)
  expect(w.records[0]?.failed.map((f) => f.key)).toContain('errand')
  expect(retroTextOf(w)).toContain('[regression]')
})

test('a closed errand finding is unmeasured: its rolling window cannot say what reached the owner since its Issue closed', async () => {
  const key = errandsRepeated(errandGroups([errand(5), errand(4)], passNow, groupKeyOf))[0]?.key ?? ''
  expect(key).not.toBe('')
  const w = frictionWorld({}, false, {
    counts: [],
    errands: async () => [errand(1)],
    closedFindings: [
      {
        issue: 'issue_7',
        loop: 'friction',
        repo: 'vps',
        key,
        figure: 2,
        verdict: null,
        outcome: 'done',
        filedAt: new Date(passNow.getTime() - 20 * DAY),
        closedAt: new Date(passNow.getTime() - 15 * DAY),
      },
    ],
  })
  await frictionPass(w.deps)
  expect(w.verdicts).toEqual([{ issue: 'issue_7', key, verdict: 'unmeasured', measured: null }])
})

test('a command one open repo raised keeps its words on the dotfiles Issue', async () => {
  const cmd = { matchKey: 'cmd:0123456789abcdef' }
  const w = frictionWorld({}, false, {
    counts: [],
    errands: async () => [errand(2, cmd), errand(1, { ...cmd, summary: 'Reseal it', doneNote: 'sealed' })],
  })
  await frictionPass(w.deps)
  const body = w.bodies.find((b) => b.title.startsWith('End the need'))
  expect(body).toMatchObject({ repo: 'dotfiles', title: 'End the need for hands: Reseal it' })
  expect(body?.text).toContain('closed done by owner: sealed')
  expect(body?.text).not.toContain('its words are not copied')
})

test('words of a work repo, an unknown repo or a request are in neither the title nor the text', async () => {
  const shut = { open: false, summary: 'Secret words', doneNote: 'private note' }
  for (const errands of [
    [
      errand(2, { ...shut, repo: 'work-repo-1', matchKey: 'need:work-repo-1:k' }),
      errand(1, { ...shut, repo: 'work-repo-1', matchKey: 'need:work-repo-1:k' }),
    ],
    [
      errand(2, { ...shut, repo: null, matchKey: 'ask:ask-human:abc' }),
      errand(1, { ...shut, repo: null, matchKey: 'ask:ask-human:abc' }),
    ],
  ]) {
    const w = frictionWorld({}, false, { counts: [], errands: async () => errands })
    await frictionPass(w.deps)
    const body = w.bodies.find((b) => b.title.startsWith('End the need'))
    expect(body).toMatchObject({
      repo: 'dotfiles',
      title: 'End the need for hands: a need whose words stay where it was raised',
    })
    for (const word of ['Secret words', 'private note', 'work-repo-1', 'need:', 'ask:'])
      expect(body?.text).not.toContain(word)
    // the ids are the way back to the words
    for (const e of errands) expect(body?.text).toContain(e.id)
  }
})

test('one open Errand among closed ones names the Issue, and only its words are copied', async () => {
  const cmd = { matchKey: 'cmd:0123456789abcdef' }
  const w = frictionWorld({}, false, {
    counts: [],
    errands: async () => [
      errand(3, { ...cmd, summary: 'Open words' }),
      errand(1, { ...cmd, open: false, repo: 'work-repo-1', summary: 'Secret words', doneNote: 'private note' }),
    ],
  })
  await frictionPass(w.deps)
  const body = w.bodies.find((b) => b.title.startsWith('End the need'))
  expect(body?.title).toBe('End the need for hands: Open words')
  for (const word of ['Secret words', 'private note', 'work-repo-1']) expect(body?.text).not.toContain(word)
})

test('the ask and the newest Errand come before the cut a repeat note makes', () => {
  const many = Array.from({ length: 12 }, (_, i) => errand(12 - i, { summary: 'x'.repeat(200) }))
  const group = errandGroups(many, passNow, groupKeyOf)[0]
  const head = group ? errandGroupText(group).slice(0, 2000) : ''
  expect(head).toContain('Ask:')
  expect(head).toContain(many.at(-1)?.id ?? 'missing')
})
