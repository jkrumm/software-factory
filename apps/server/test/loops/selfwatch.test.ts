import { expect, test } from 'bun:test'
import { loadLoopSettings } from '../../src/app/loops/settings.ts'
import { fingerprintOf } from '../../src/domains/intake/rules.ts'
import {
  confirmedHeartbeat,
  DATABASE_RECHECK_GAP_MS,
  DATABASE_RECHECKS,
  evidenceHash,
  heartbeatFindings,
  hostSampleIsFresh,
  idleFindings,
  inertRegressionFindings,
  planSelfwatch,
  processStormFindings,
  signalText,
  swapGrowthFindings,
  waitFindings,
} from '../../src/domains/improve/selfwatch.ts'
import { FINDING_KINDS } from '../../src/domains/improve/selfwatch-model.ts'
import type { Finding, HeartbeatFact, HostMinute, SelfwatchRow } from '../../src/domains/improve/selfwatch-model.ts'
import { isBuiltinInert } from '../../src/domains/quality/evidence.ts'

const NOW = new Date('2026-11-08T12:00:00Z')
const minutes = (n: number) => new Date(NOW.getTime() - n * 60_000)

test('the kinds: fourteen conditions, and none of ci_red, routes_slow, migration_clash or process_growth, which the factory no longer files', () => {
  expect(FINDING_KINDS).toHaveLength(14)
  for (const gone of ['ci_red', 'routes_slow', 'migration_clash', 'process_growth'])
    expect(FINDING_KINDS).not.toContain(gone)
})

const timer = (until: Date) => ({
  issue: 'issue_7',
  title: 'Wait for the window',
  reason: 'timer' as const,
  since: 4,
  sinceAt: minutes(300),
  until: until.toISOString(),
  after: [],
})

test('wait_overdue: a timer past its time by more than the grace', () => {
  expect(waitFindings([timer(minutes(11))], NOW, 10 * 60_000)).toHaveLength(1)
  expect(waitFindings([timer(minutes(9))], NOW, 10 * 60_000)).toEqual([])
  expect(waitFindings([timer(minutes(-30))], NOW, 10 * 60_000)).toEqual([])
  const [found] = waitFindings([timer(minutes(11))], NOW, 10 * 60_000)
  expect(found?.subject).toBe('issue_7:timer')
  expect(found?.facts.join('\n')).toContain('until:')
})

test('wait_overdue: a dependency once every Issue it is after closed more than the grace ago', () => {
  const wait = (closes: (number | null)[]) => ({
    issue: 'issue_8',
    title: 'Needs two others',
    reason: 'dependency' as const,
    since: 2,
    sinceAt: minutes(600),
    until: null,
    after: closes.map((c, i) => ({ issue: `issue_${i + 1}`, closedAt: c === null ? null : minutes(c) })),
  })
  expect(waitFindings([wait([60, 30])], NOW, 10 * 60_000)).toHaveLength(1)
  // the last close decides
  expect(waitFindings([wait([60, 5])], NOW, 10 * 60_000)).toEqual([])
  // one still open: the wait is not over
  expect(waitFindings([wait([60, null])], NOW, 10 * 60_000)).toEqual([])
})

test('lead_idle: idle past the threshold only', () => {
  const lead = (idle: number) => ({
    issue: 'issue_3',
    title: 'Slow work',
    lead: 'lead-3-1',
    idleSince: minutes(idle),
    background: false,
    inMergeLine: false,
  })
  const found = idleFindings([lead(25), lead(5)], NOW, { idleLeadMs: 20 * 60_000, idleBackgroundMs: 90 * 60_000 })
  expect(found).toHaveLength(1)
  expect(found[0]?.subject).toBe('lead-3-1')
  expect(found[0]?.facts.join('\n')).toContain('threshold: 20 min')
})

test('inert_regression: only a ship whose stored paths are all inert', () => {
  const reg = (ship: { commits: string[]; paths: string[]; deploys: boolean } | null) => ({
    issue: 'issue_5',
    title: 'Docs ship',
    detail: 'verify red',
    ship,
  })
  const inert = { commits: ['a'.repeat(40)], paths: ['docs/x.md', 'apps/server/test/a.test.ts'], deploys: false }
  const found = inertRegressionFindings([reg(inert)], isBuiltinInert)
  expect(found).toHaveLength(1)
  expect(found[0]?.facts.join('\n')).toContain('docs/x.md')
  expect(
    inertRegressionFindings([reg({ ...inert, paths: ['docs/x.md', 'apps/server/src/a.ts'] })], isBuiltinInert),
  ).toEqual([])
  expect(inertRegressionFindings([reg({ ...inert, deploys: true })], isBuiltinInert)).toEqual([])
  expect(inertRegressionFindings([reg({ ...inert, paths: [] })], isBuiltinInert)).toEqual([])
  expect(inertRegressionFindings([reg(null)], isBuiltinInert)).toEqual([])
})

test('heartbeat_stale: a class per reason, never while ok', () => {
  expect(heartbeatFindings({ ok: true, reason: null, tickAt: null, queueMovedAt: null }, NOW)).toEqual([])
  const tick = heartbeatFindings(
    { ok: false, reason: 'the last successful tick was 400 s ago', tickAt: '2026-11-08T11:50:00Z', queueMovedAt: null },
    NOW,
  )
  expect(tick.map((f) => f.subject)).toEqual(['tick'])
  const later = heartbeatFindings(
    { ok: false, reason: 'the last successful tick was 700 s ago', tickAt: '2026-11-08T11:50:00Z', queueMovedAt: null },
    new Date(NOW.getTime() + 300_000),
  )
  // the seconds in the reason and the clock are context: the evidence is the same
  expect(evidenceHash(later[0] as Finding)).toBe(evidenceHash(tick[0] as Finding))
  // a restart: no tick yet is the same episode, not changed evidence
  const restarted = heartbeatFindings(
    { ok: false, reason: 'no tick has succeeded yet', tickAt: null, queueMovedAt: null },
    NOW,
  )
  expect(evidenceHash(restarted[0] as Finding)).toBe(evidenceHash(tick[0] as Finding))
  const database = heartbeatFindings({ ok: false, reason: 'connection refused', tickAt: null, queueMovedAt: null }, NOW)
  expect(database.map((f) => f.subject)).toEqual(['database'])
  // the dead-man is its own class: never filed as a database that does not answer
  const idle = heartbeatFindings(
    {
      ok: false,
      reason: 'no lead has started and nothing has shipped for 3 h while 3 Issues are ready',
      tickAt: null,
      queueMovedAt: null,
    },
    NOW,
  )
  expect(idle.map((f) => f.subject)).toEqual(['idle'])
  expect(idle[0]?.title).toContain('ready work waits')
})

const beat = (reason: string | null): HeartbeatFact => ({
  ok: reason === null,
  reason,
  tickAt: null,
  queueMovedAt: null,
})

test('confirmedHeartbeat: one slow database answer on a loaded host is not a stale heartbeat', async () => {
  const slow = beat('the database did not answer within 2000 ms')
  const reads = [slow, beat(null)]
  const pauses: number[] = []
  const got = await confirmedHeartbeat(
    async () => reads.shift() as HeartbeatFact,
    async (ms) => void pauses.push(ms),
  )
  expect(got.ok).toBe(true)
  expect(pauses).toEqual([DATABASE_RECHECK_GAP_MS])
})

test('confirmedHeartbeat: a database that misses every read stays stale, after a bounded number of reads', async () => {
  let reads = 0
  const got = await confirmedHeartbeat(
    async () => {
      reads++
      return beat('the database did not answer within 2000 ms')
    },
    async () => {},
  )
  expect(got.ok).toBe(false)
  expect(reads).toBe(1 + DATABASE_RECHECKS)
})

test('confirmedHeartbeat: a tick problem or a healthy beat is read once', async () => {
  for (const reason of [
    'no tick has succeeded yet',
    'the last successful tick was 400 s ago',
    'no lead has started and nothing has shipped for 3 h while 3 Issues are ready',
    null,
  ]) {
    let reads = 0
    await confirmedHeartbeat(
      async () => {
        reads++
        return beat(reason)
      },
      async () => {},
    )
    expect(reads).toBe(1)
  }
})

test('a signal text is at most eight lines', () => {
  const found = finding(
    'many',
    Array.from({ length: 12 }, (_, i) => `fact ${i}`),
  )
  expect(signalText(found, 'software-factory').split('\n').length).toBeLessThanOrEqual(8)
})

const finding = (subject: string, facts: string[]): Finding => ({
  kind: 'lead_idle',
  subject,
  title: `Self-watch: a fixture for ${subject}`,
  facts,
  context: [],
  reproduce: 'make check',
})

const rowOf = (f: Finding, over: Partial<SelfwatchRow> = {}): SelfwatchRow => ({
  issueId: 'issue_1',
  repo: 'software-factory',
  figure: null,
  subjectKey: `${f.kind}:${f.subject}`,
  kind: f.kind,
  firstSeenAt: minutes(60),
  lastSeenAt: minutes(5),
  evidenceHash: evidenceHash(f),
  lastFiledAt: minutes(60),
  signalId: null,
  clearedAt: null,
  ...over,
})

test('plan: a new subject is filed', () => {
  const f = finding('CI', ['run 1'])
  const plan = planSelfwatch([f], [], NOW)
  expect(plan.file.map((a) => a.why)).toEqual(['new'])
  expect(plan.touch).toEqual([])
  expect(plan.clear).toEqual([])
})

test('plan: an open subject with the same evidence is only seen again', () => {
  const f = finding('CI', ['run 1'])
  const plan = planSelfwatch([f], [rowOf(f)], NOW)
  expect(plan.file).toEqual([])
  expect(plan.touch).toEqual(['lead_idle:CI'])
})

test('plan: changed evidence files again under the same title and keeps the episode start', () => {
  const before = finding('CI', ['run 1'])
  const after = finding('CI', ['run 2'])
  const plan = planSelfwatch([after], [rowOf(before)], NOW)
  expect(plan.file).toHaveLength(1)
  expect(plan.file[0]?.why).toBe('changed')
  expect(plan.file[0]?.finding.title).toBe(before.title)
  expect(plan.file[0]?.firstSeenAt).toEqual(minutes(60))
})

test('plan: an absent subject is cleared once, and files anew when it reappears', () => {
  const f = finding('CI', ['run 1'])
  const gone = planSelfwatch([], [rowOf(f)], NOW)
  expect(gone.clear).toEqual(['lead_idle:CI'])
  expect(planSelfwatch([], [rowOf(f, { clearedAt: minutes(1) })], NOW).clear).toEqual([])
  const back = planSelfwatch([f], [rowOf(f, { clearedAt: minutes(1) })], NOW)
  expect(back.file.map((a) => a.why)).toEqual(['reappeared'])
  expect(back.file[0]?.firstSeenAt).toEqual(NOW)
})

test('plan: a source that was not read clears nothing', () => {
  const f = finding('CI', ['run 1'])
  expect(planSelfwatch([], [rowOf(f)], NOW, new Set(['lead_idle'])).clear).toEqual([])
})

test('titles of different subjects have different fingerprints, and one subject keeps its own', () => {
  const titles = [
    ...waitFindings(
      [
        { ...timer(minutes(30)), issue: 'issue_1', title: 'Alpha work' },
        { ...timer(minutes(30)), issue: 'issue_2', title: 'Beta work' },
      ],
      NOW,
      0,
    ),
    ...idleFindings(
      [
        {
          issue: 'issue_1',
          title: 'Alpha work',
          lead: 'lead-1-1',
          idleSince: minutes(90),
          background: false,
          inMergeLine: false,
        },
        {
          issue: 'issue_2',
          title: 'Beta work',
          lead: 'lead-2-1',
          idleSince: minutes(90),
          background: false,
          inMergeLine: false,
        },
      ],
      NOW,
      { idleLeadMs: 60_000, idleBackgroundMs: 60_000 },
    ),
    ...heartbeatFindings({ ok: false, reason: 'no tick has succeeded yet', tickAt: null, queueMovedAt: null }, NOW),
  ].map((f) => fingerprintOf('software-factory', f.title))
  expect(new Set(titles).size).toBe(titles.length)

  const [a] = waitFindings([timer(minutes(30))], NOW, 0)
  const [b] = waitFindings([timer(minutes(30))], new Date(NOW.getTime() + 3_600_000), 0)
  expect(fingerprintOf('software-factory', (a as Finding).title)).toBe(
    fingerprintOf('software-factory', (b as Finding).title),
  )
})

test('settings: the loop is every five minutes at least, off when the tick is off, and the keys are read', () => {
  expect(loadLoopSettings({}).intervalMs.selfwatch).toBe(5 * 60_000)
  expect(loadLoopSettings({ FACTORY_TICK_MS: '0' }).intervalMs.selfwatch).toBe(0)
  const set = loadLoopSettings({
    FACTORY_LOOP_SELFWATCH_MS: '1000',
    FACTORY_SELFWATCH_GRACE_MS: '5000',
  })
  expect(set.intervalMs.selfwatch).toBe(1000)
  expect(set.selfwatchGraceMs).toBe(5000)
  expect(loadLoopSettings({}).selfwatchGraceMs).toBe(10 * 60_000)
})

const swap = (rises: (number | null)[], processes: number | null = null): HostMinute[] =>
  rises.map((swapUsedPct, i) => ({ at: minutes(rises.length - 1 - i), swapUsedPct, processes }))

test('swap_growth: 15 minutes in a row that never fell and ended higher', () => {
  const rising = Array.from({ length: 16 }, (_, i) => 20 + i * 0.5)
  expect(swapGrowthFindings(swap(rising), NOW).map((f) => f.subject)).toEqual(['host'])
  // equal minutes in between still count, a fall, a missing reading or too few minutes do not
  const plateau = rising.map((v, i) => (i === 7 ? (rising[6] as number) : v))
  expect(swapGrowthFindings(swap(plateau), NOW)).toHaveLength(1)
  expect(swapGrowthFindings(swap(rising.map((v, i) => (i === 8 ? 1 : v))), NOW)).toEqual([])
  expect(swapGrowthFindings(swap(rising.map((v, i) => (i === 8 ? null : v))), NOW)).toEqual([])
  expect(swapGrowthFindings(swap(rising.slice(1)), NOW)).toEqual([])
  // swap that sits at one level, or rises by noise, is not growth
  expect(swapGrowthFindings(swap(rising.map(() => 40)), NOW)).toEqual([])
  // one burst is a step, not fifteen minutes of growth (3.4% to 6.1% in one minute, flat after, 2026-11-18)
  const burst = Array.from({ length: 16 }, (_, i) => (i < 12 ? 3.4 : 6.1))
  expect(swapGrowthFindings(swap(burst), NOW)).toEqual([])
  // two or three minutes of burst, then flat or falling (5.8% to 9.8% to 15.1%, 2026-11-20), is a step too
  const twoMinuteBurst = Array.from({ length: 16 }, (_, i) => (i < 13 ? 5.8 : i === 13 ? 9.8 : 15.1))
  expect(swapGrowthFindings(swap(twoMinuteBurst), NOW)).toEqual([])
  // a burst inside a rise that goes on is judged on the rest of it
  const burstThenGrowing = Array.from({ length: 16 }, (_, i) => 3.4 + (i >= 4 ? 2.7 : 0) + i * 0.1)
  expect(swapGrowthFindings(swap(burstThenGrowing), NOW)).toHaveLength(1)
  expect(swapGrowthFindings(swap(rising.map((_, i) => 40 + i * 0.01)), NOW)).toEqual([])
  // a gap in the minutes breaks the run; a host loop that stopped is no growth now
  const gap = swap(rising).map((m, i) => (i < 8 ? { ...m, at: new Date(m.at.getTime() - 300_000) } : m))
  expect(swapGrowthFindings(gap, NOW)).toEqual([])
  expect(swapGrowthFindings(swap(rising), new Date(NOW.getTime() + 600_000))).toEqual([])
  // the run is the tail: a longer rise is the same evidence
  const longer = [10, 12, ...rising]
  expect(evidenceHash(swapGrowthFindings(swap(longer), NOW)[0] as Finding)).toBe(
    evidenceHash(swapGrowthFindings(swap(rising), NOW)[0] as Finding),
  )
})

test('process_storm: the count over the cap for three samples in a row, with a reading', () => {
  const count = (...counts: (number | null)[]) =>
    swap(
      counts.map(() => 1),
      null,
    ).map((m, i) => ({ ...m, processes: counts[i] ?? null }))
  expect(processStormFindings(count(600, 3000, 3100, 3200), 2500, NOW).map((f) => f.subject)).toEqual(['host'])
  expect(processStormFindings(count(3000, 3100, 2500), 2500, NOW)).toEqual([])
  expect(processStormFindings(count(3000, null, 3200), 2500, NOW)).toEqual([])
  expect(processStormFindings(count(3000, 3100), 2500, NOW)).toEqual([])
  expect(processStormFindings(count(3000, 3100, 3200), 2500, new Date(NOW.getTime() + 600_000))).toEqual([])
})

test('swap_growth: one skipped host tick does not break the run; the host samples are fresh only within three minutes', () => {
  const rising = Array.from({ length: 17 }, (_, i) => 20 + i * 0.5)
  const skipped = swap(rising).filter((_, i) => i !== 9)
  expect(swapGrowthFindings(skipped, NOW)).toHaveLength(1)
  expect(hostSampleIsFresh(swap([1, 2]), NOW)).toBe(true)
  expect(hostSampleIsFresh(swap([1, 2]), new Date(NOW.getTime() + 600_000))).toBe(false)
  expect(hostSampleIsFresh([], NOW)).toBe(false)
})
