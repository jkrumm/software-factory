import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { CapacityLoopModel, KpiModel, STEP_IMAGE_REVISION } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { readCapacityLoop } from '../../src/read/capacity-loop.ts'
import { readKpis } from '../../src/read/kpis.ts'
import { CAPACITY_KINDS } from '../../src/read/queue-time.ts'
import { redactCapacityLoop } from '../../src/read/throughput-redact.ts'

/**
 * The capacity-loop figures against plain SQL written here in another shape (scalar subqueries, FILTER, generate_series,
 * array indexing for the nearest rank) over the same rows: a figure that drifts from the read code fails one of them.
 * Seeded with the edge rows: null facts, a dry reaper row, rows outside the window, days with nothing.
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const DAYS = 7
const FROM = new Date(NOW.getTime() - DAYS * 24 * 3_600_000)
const t = (iso: string): Date => new Date(`2026-${iso}:00Z`)
const constants = {
  loadCeiling: 8,
  slots: 2,
  reaperGraceMs: 300_000,
  swapoutCeilingMb: 2048,
  swapCeilingPct: 80,
  loadPerCore: 3,
  cores: 12,
}

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
  await seed()
})
afterAll(() => db.stop())

let keys = 0
async function closedIssue(id: string, filedAt: Date, closedAt: Date, outcome: string) {
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', ${outcome}, 2)`
  const insert = (version: number, kind: string, at: Date, to: string, from: string | null) => sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, ${kind}, '{}'::jsonb, 'factory', ${at}, 'applied', ${version}, ${from}, ${to})`
  await insert(1, 'filed', filedAt, 'settling', null)
  await insert(2, 'closed', closedAt, 'closed', 'working')
}

async function seed() {
  // Issues closed: two on 11-02, one on 11-05, one before the window; one still open is not closed
  await closedIssue('issue_1', t('10-25T09:00'), t('11-02T09:00'), 'done')
  await closedIssue('issue_2', t('10-25T09:00'), t('11-02T23:59'), 'cancelled')
  await closedIssue('issue_3', t('10-25T09:00'), t('11-05T00:00'), 'done')
  await closedIssue('issue_4', t('10-20T09:00'), t('10-30T09:00'), 'done')
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_5', 'app', 'queued', 1)`

  // host minutes: [at, load, ceiling, leads, queued, seats]
  const host: Array<[Date, number | null, number | null, number | null, number | null, number | null]> = [
    [t('11-02T10:00'), 9, 8, 1, 2, 3], // over the ceiling
    [t('11-02T10:01'), 7, 8, 3, 1, 3], // under it
    [t('11-02T10:02'), 9, null, 1, 1, 4], // no ceiling: not over
    [t('11-02T10:03'), null, 8, null, 1, 4], // no load, no leads: neither
    [t('11-02T10:04'), 12, 8, 4, 0, 6], // over; nothing queued
    [t('11-02T10:05'), 1, 8, 5, 3, 4],
    [t('11-04T08:00'), 20, 8, 0, 5, 2], // over
    [t('11-04T08:01'), 20, 8, 0, 5, 6], // over
    [t('11-01T00:00'), 8, 8, 2, 0, 3], // load equal to the ceiling: not over
    [t('10-31T11:59'), 99, 1, 0, 9, 9], // before the window
    [NOW, 99, 1, 0, 9, 9], // the window ends before `now`
  ]
  for (const [at, load, ceiling, leads, queued, seats] of host)
    await sql`INSERT INTO factory.host_samples (at, load, leads, queued, seats, load_ceiling)
      VALUES (${at}, ${load}, ${leads}, ${queued}, ${seats}, ${ceiling})`

  // queue intervals: [issue, kind, from, to (null: open)]. 10:00 memory; 10:02 memory and claim together; 11-04 08:00 only an
  // `after` edge (chain), then 08:01 the memory fit beside it; issue_3 waits behind a drained queue at 10:02 beside the other two;
  // issue_5 has been waiting for an account cap since 11-06 12:00
  const waits: Array<[string, string, string, Date, Date | null]> = [
    ['issue_5', 'app', 'memory', t('11-02T10:00'), t('11-02T10:03')],
    ['issue_1', 'api', 'claim', t('11-02T10:02'), t('11-02T10:04')],
    ['issue_3', 'app', 'drain', t('11-02T10:02'), t('11-02T10:03')],
    ['issue_2', 'app', 'chain', t('11-04T08:00'), t('11-04T08:02')],
    ['issue_5', 'web', 'memory_fit', t('11-04T08:01'), t('11-04T08:02')],
    ['issue_5', 'web', 'cap', t('11-06T12:00'), null],
    ['issue_4', 'api', 'cap', t('11-03T12:00'), t('11-03T12:01')], // a second repo behind the same kind, in a minute with no sample
    ['issue_4', 'api', 'claim', t('10-30T09:00'), t('10-30T10:00')], // before the window
  ]
  for (const [issue, project, kind, from, to] of waits)
    await sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
      VALUES (${issue}, ${project}, ${kind}, 'because', ${from}, ${to})`

  // test-slot steps: [at, name, peak, duration, wait]
  const steps: Array<[Date, string, number | null, number, number]> = [
    [t('11-02T10:00'), 'software-factory check', 3000, 600_000, 1000],
    [t('11-02T10:10'), 'software-factory check', 4000, 700_000, 5000],
    [t('11-04T08:00'), 'software-factory check', 3500, 650_000, 3000],
    [t('11-04T08:10'), 'software-factory test', 1200, 100_000, 200],
    [t('11-05T09:00'), 'software-factory test', null, 90_000, 400], // peak unread: counts for the wait, not for memory
    [t('10-30T09:00'), 'software-factory check', 9999, 1, 99_999], // before the window
    ...Array.from({ length: 9 }, (_, i): [Date, string, number | null, number, number] => [
      t('11-05T10:00'),
      `step ${i + 1}`,
      100 * (i + 1),
      1000 * (i + 1),
      10 * (i + 1),
    ]),
  ]
  for (const [at, name, peak, duration, wait] of steps)
    await sql`INSERT INTO factory.step_costs (at, name, peak_rss_mib, duration_ms, wait_ms)
      VALUES (${at}, ${name}, ${peak}, ${duration}, ${wait})`

  // slot waits: [at, repo, outcome, wait, split]; one before the window, one with no repo
  const slotWaits: Array<[Date, string | null, string, number, Record<string, number>]> = [
    [t('11-02T10:00'), '/src/alpha', 'granted', 30_000, { load: 20_000, line: 10_000 }],
    [t('11-03T10:00'), '/src/alpha', 'granted', 600_000, { memory: 600_000 }],
    [t('11-04T10:00'), '/src/alpha', 'gave_up', 90_000, { load: 90_000 }],
    [t('11-04T11:00'), '/src/beta', 'granted', 1_000, { slots: 1_000 }],
    [t('11-04T12:00'), null, 'granted', 5_000, { slots: 5_000 }],
    [t('10-30T09:00'), '/src/alpha', 'granted', 999_999, { memory: 999_999 }],
  ]
  for (const [at, repo, outcome, wait, split] of slotWaits)
    await sql`INSERT INTO factory.slot_waits (at, name, repo, outcome, wait_ms, split)
      VALUES (${at}, 'alpha unit', ${repo}, ${outcome}, ${wait}, ${JSON.stringify(split)}::text::jsonb)`

  // lead processes: repo alpha has 3 attempts, repo beta 12 (only the newest 10 count), minute samples per attempt
  const lead = async (repo: string, n: number, peakOf: (i: number) => number) => {
    for (let i = 1; i <= n; i++) {
      for (let m = 0; m < 3; m++)
        await sql`INSERT INTO factory.lead_samples (at, worktree, repo, issue, attempt, rss_mib, procs)
          VALUES (${new Date(t('11-01T00:00').getTime() + (i * 60 + m) * 60_000)}, ${`/wt/${repo}-${i}`}, ${repo}, ${i}, 1,
            ${Math.round((peakOf(i) * (m + 1)) / 3)}, 5)`
    }
  }
  await lead('alpha', 3, (i) => 1000 * i)
  await lead('beta', 12, (i) => 500 + 37 * ((i * 7) % 12))

  // reaper: 6 signalled in the window (the newest 5 are listed), one dry, one before the window
  const reaped: Array<[Date, number, string, string]> = [
    [t('11-02T10:00'), 1, 'SIGTERM', 'session'],
    [t('11-02T10:01'), 2, 'SIGKILL', 'worktree'],
    [t('11-02T10:02'), 3, 'dry', 'session'],
    [t('11-05T09:00'), 4, 'SIGTERM', 'session'],
    [t('11-05T09:01'), 5, 'SIGTERM', 'worktree'],
    [t('11-05T09:02'), 6, 'SIGKILL', 'session'],
    [t('11-06T09:00'), 7, 'SIGTERM', 'session'],
    [t('10-29T09:00'), 8, 'SIGKILL', 'session'],
  ]
  for (const [at, pid, signal, reason] of reaped)
    await sql`INSERT INTO factory.reaped_processes (at, pid, session, worktree, comm, signal, reason, age_s)
      VALUES (${at}, ${pid}, ${`lead-${pid}-1`}, '/wt/x', ${`proc${pid}`}, ${signal}, ${reason}, 600)`
}

/** The UTC dates of the window, one row each, with the figure of that day from a scalar subquery. */
async function daily(figure: string): Promise<Array<{ day: string; value: number | null }>> {
  const rows: Array<{ day: string; value: string | number | null }> = await sql.unsafe(
    `SELECT to_char(d, 'YYYY-MM-DD') AS day, (${figure}) AS value
     FROM generate_series(date_trunc('day', $1::timestamptz AT TIME ZONE 'UTC'), date_trunc('day', $2::timestamptz AT TIME ZONE 'UTC'), interval '1 day') AS g(d)
     ORDER BY d`,
    [FROM, NOW],
  )
  return rows.map((r) => ({ day: r.day, value: r.value === null ? null : Number(r.value) }))
}
const inDay = (col: string) => `(${col} AT TIME ZONE 'UTC')::date = g.d::date AND ${col} >= $1 AND ${col} < $2`
const inWindow = (col: string) => `${col} >= $1 AND ${col} < $2`

/** One figure of a query over the window; NaN when the query found none, which no assertion accepts. */
async function scalar(query: string): Promise<number> {
  const [row] = await sql.unsafe(query, [FROM, NOW])
  const value = (row as { v: string | number | null }).v
  return value === null ? Number.NaN : Number(value)
}

type Days = Array<{ day: string; value: number | null }>
function expectDays(got: Days, want: Days, digits: number) {
  expect(got).toHaveLength(want.length)
  got.forEach((d, i) => {
    const w = want[i]
    if (!w) throw new Error(`no expected figure for ${d.day}`)
    expect(d.day).toBe(w.day)
    if (w.value === null) expect(d.value).toBeNull()
    else expect(d.value).toBeCloseTo(w.value, digits)
  })
}

describe('GET /v1/capacity-loop figures', () => {
  test('the queue time held by capacity is one number in the KPI part and in the capacity loop', async () => {
    const loop = CapacityLoopModel.parse(await readCapacityLoop(sql, { now: NOW, days: DAYS, constants }))
    const kpis = KpiModel.parse(await readKpis(sql, { now: NOW, days: DAYS }))
    const part = kpis.kpis.find((k) => k.key === 'queue_wait_p90')?.parts.find((p) => p.key === 'capacity')
    const heldByCapacity = loop.queueByReason
      .filter((r) => CAPACITY_KINDS.includes(r.kind))
      .reduce((sum, r) => sum + r.queuedHours, 0)
    expect(heldByCapacity).toBeGreaterThan(0)
    expect(part?.value).toBeCloseTo(heldByCapacity * 3_600_000, 3)
  })

  test('every figure equals plain SQL over the same rows', async () => {
    const model = CapacityLoopModel.parse(await readCapacityLoop(sql, { now: NOW, days: DAYS, constants }))

    // the window's days, 10-31 to 11-07, each present once
    expect(model.throughput.perDay.map((d) => d.day)).toEqual([
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
    ])

    // throughput
    expect(model.throughput.total).toBe(
      await scalar(
        `SELECT count(*) AS v FROM factory.issue_events e WHERE e.to_state = 'closed' AND e.result = 'applied' AND ${inWindow('e.at')}`,
      ),
    )
    expect(model.throughput.perDay).toEqual(
      await daily(
        `SELECT count(*) AS v FROM factory.issue_events e WHERE e.to_state = 'closed' AND e.result = 'applied' AND ${inDay('e.at')}`,
      ),
    )
    expect(model.throughput.total).toBe(3)

    // what the queue waited for: queued hours by kind clipped to the window (an open interval runs to its end)
    const hours = (minutes: number) => minutes / 60
    const wanted = [
      {
        kind: 'cap',
        queuedHours: 24 + hours(1),
        issues: 2,
        byRepo: [
          { repo: 'web', queuedHours: 24, issues: 1 },
          { repo: 'api', queuedHours: hours(1), issues: 1 },
        ],
      },
      { kind: 'memory', queuedHours: hours(3), issues: 1, byRepo: [{ repo: 'app', queuedHours: hours(3), issues: 1 }] },
      { kind: 'chain', queuedHours: hours(2), issues: 1, byRepo: [{ repo: 'app', queuedHours: hours(2), issues: 1 }] },
      { kind: 'claim', queuedHours: hours(2), issues: 1, byRepo: [{ repo: 'api', queuedHours: hours(2), issues: 1 }] },
      { kind: 'drain', queuedHours: hours(1), issues: 1, byRepo: [{ repo: 'app', queuedHours: hours(1), issues: 1 }] },
      {
        kind: 'memory_fit',
        queuedHours: hours(1),
        issues: 1,
        byRepo: [{ repo: 'web', queuedHours: hours(1), issues: 1 }],
      },
    ]
    expect(model.queueByReason.map((r) => r.kind)).toEqual(wanted.map((r) => r.kind))
    wanted.forEach((w, i) => {
      const got = model.queueByReason[i]
      expect(got?.issues).toBe(w.issues)
      expect(got?.queuedHours).toBeCloseTo(w.queuedHours, 9)
      expect(got?.byRepo.map((r) => r.repo)).toEqual(w.byRepo.map((r) => r.repo))
      w.byRepo.forEach((wr, j) => {
        expect(got?.byRepo[j]?.issues).toBe(wr.issues)
        expect(got?.byRepo[j]?.queuedHours).toBeCloseTo(wr.queuedHours, 9)
      })
      // the repos split the kind's queued hours without loss
      expect(got?.byRepo.reduce((sum, r) => sum + r.queuedHours, 0)).toBeCloseTo(w.queuedHours, 9)
    })

    // minutes over the load ceiling
    const over = (col: string) =>
      `SELECT count(*) FILTER (WHERE s.load > s.load_ceiling) AS v FROM factory.host_samples s WHERE ${col}`
    expect(model.minutesOverCeiling.total).toBe(await scalar(over(inWindow('s.at'))))
    expect(model.minutesOverCeiling.perDay).toEqual(await daily(over(inDay('s.at'))))
    expect(model.minutesOverCeiling.total).toBe(4)

    // slot wait
    const wait = (p: number, col: string) =>
      `SELECT percentile_cont(${p}) WITHIN GROUP (ORDER BY c.wait_ms) AS v FROM factory.step_costs c WHERE ${col}`
    expect(model.slotWait.n).toBe(
      await scalar(`SELECT count(*) AS v FROM factory.step_costs c WHERE ${inWindow('c.at')}`),
    )
    expect(model.slotWait.p50Ms).toBeCloseTo(await scalar(wait(0.5, inWindow('c.at'))), 6)
    expect(model.slotWait.p90Ms).toBeCloseTo(await scalar(wait(0.9, inWindow('c.at'))), 6)
    expectDays(model.slotWait.perDayP50, await daily(wait(0.5, inDay('c.at'))), 6)
    // a day with no steps is null, not 0
    expect(model.slotWait.perDayP50.find((d) => d.day === '2026-11-03')?.value).toBeNull()

    // what the waits waited for, restated by hand over the five in the window
    const reason = (name: string) => model.slotWait.byReason.find((r) => r.reason === name)
    expect(model.slotWait.byReason.map((r) => r.reason)).toEqual(['memory', 'load', 'line', 'slots'])
    expect(reason('memory')).toMatchObject({ waits: 1, totalMs: 600_000, maxMs: 600_000 })
    expect(reason('load')).toMatchObject({ waits: 2, totalMs: 110_000, maxMs: 90_000 })
    expect(reason('load')?.p50Ms).toBeCloseTo(55_000, 6)
    expect(reason('slots')).toMatchObject({ waits: 2, totalMs: 6_000, maxMs: 5_000 })
    expect(model.slotWait.byRepo.map((r) => r.repo)).toEqual(['alpha', '(unknown)', 'beta'])
    const alpha = model.slotWait.byRepo[0]
    expect(alpha).toMatchObject({ waits: 3, totalMs: 720_000, maxMs: 600_000 })
    expect(alpha?.p50Ms).toBeCloseTo(90_000, 6)
    expect(alpha?.byReason.map((r) => [r.reason, r.totalMs])).toEqual([
      ['memory', 600_000],
      ['load', 110_000],
      ['line', 10_000],
    ])

    // top steps by memory
    const stepRows: Array<Record<string, string | number>> = await sql.unsafe(
      `SELECT n.name,
         (SELECT count(*) FROM factory.step_costs c WHERE c.name = n.name AND c.peak_rss_mib IS NOT NULL AND ${inWindow('c.at')}) AS runs,
         (SELECT max(c.peak_rss_mib) FROM factory.step_costs c WHERE c.name = n.name AND ${inWindow('c.at')}) AS max_peak,
         (SELECT percentile_cont(0.8) WITHIN GROUP (ORDER BY c.peak_rss_mib) FROM factory.step_costs c WHERE c.name = n.name AND ${inWindow('c.at')}) AS p80,
         (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY c.duration_ms) FROM factory.step_costs c WHERE c.name = n.name AND c.peak_rss_mib IS NOT NULL AND ${inWindow('c.at')}) AS dur,
         (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY c.wait_ms) AS v FROM factory.step_costs c WHERE c.name = n.name AND c.peak_rss_mib IS NOT NULL AND ${inWindow('c.at')}) AS wait
       FROM (SELECT DISTINCT name FROM factory.step_costs WHERE ${inWindow('at')} AND peak_rss_mib IS NOT NULL) n
       ORDER BY max_peak DESC, n.name LIMIT 8`,
      [FROM, NOW],
    )
    expect(model.topSteps).toHaveLength(8)
    expect(model.topSteps).toEqual(
      stepRows.map((r) => ({
        name: String(r.name),
        runs: Number(r.runs),
        maxPeakMib: Number(r.max_peak),
        p80PeakMib: Number(r.p80),
        medianDurationMs: Number(r.dur),
        medianWaitMs: Number(r.wait),
      })),
    )
    expect(model.topSteps[0]).toMatchObject({ name: 'software-factory check', runs: 3, maxPeakMib: 4000 })

    // lead costs: peak per worktree, the newest 10 attempts, nearest rank 0.8, the newest attempt's peak
    const leadRows: Array<Record<string, string | number>> = await sql.unsafe(
      `SELECT r.repo,
         (SELECT count(DISTINCT worktree) FROM factory.lead_samples WHERE repo = r.repo) AS attempts,
         (SELECT array_agg(p ORDER BY p) FROM (
            SELECT max(rss_mib) AS p FROM factory.lead_samples WHERE repo = r.repo
            GROUP BY worktree ORDER BY max(at) DESC, worktree LIMIT 10) k) AS sorted
       FROM (SELECT DISTINCT repo FROM factory.lead_samples) r`,
    )
    const expectedLeads = leadRows
      .map((r) => {
        const sorted = (r.sorted as unknown as Array<number | string>).map(Number)
        return {
          repo: String(r.repo),
          attempts: Number(r.attempts),
          peakMibP80: sorted[Math.ceil(0.8 * sorted.length) - 1] ?? Number.NaN,
        }
      })
      .sort((a, b) => b.peakMibP80 - a.peakMibP80 || a.repo.localeCompare(b.repo))
    expect(model.leadCosts).toEqual(expectedLeads)
    expect(model.leadCosts.map((l) => l.attempts).sort()).toEqual([12, 3])

    // reaped: signalled only
    const signalled = `r.signal IN ('SIGTERM', 'SIGKILL')`
    expect(model.reaped.total).toBe(
      await scalar(`SELECT count(*) AS v FROM factory.reaped_processes r WHERE ${signalled} AND ${inWindow('r.at')}`),
    )
    expect(model.reaped.perDay).toEqual(
      await daily(`SELECT count(*) AS v FROM factory.reaped_processes r WHERE ${signalled} AND ${inDay('r.at')}`),
    )
    expect(model.reaped.total).toBe(6)
    const newest: Array<{ comm: string; session: string; reason: 'session' | 'worktree'; at: Date }> = await sql.unsafe(
      `SELECT comm, session, reason, at FROM factory.reaped_processes r WHERE r.signal <> 'dry' AND ${inWindow('r.at')} ORDER BY r.at DESC LIMIT 5`,
      [FROM, NOW],
    )
    expect(model.reaped.newest).toEqual(newest.map((r) => ({ ...r, at: r.at.toISOString() })))
    expect(model.reaped.newest.map((r) => r.comm)).toEqual(['proc7', 'proc6', 'proc5', 'proc4', 'proc2'])

    expect(model.constants).toEqual(constants)
  })

  test('the read token sees the work repos of a reason summed under one name', async () => {
    const model = CapacityLoopModel.parse(await readCapacityLoop(sql, { now: NOW, days: DAYS, constants }))
    // only `app` is an open project: `api` and `web` are work repos
    const shown = CapacityLoopModel.parse(redactCapacityLoop(model, [{ name: 'app', repo: '/src/app' }]))
    const cap = shown.queueByReason.find((r) => r.kind === 'cap')
    expect(cap?.byRepo.map((r) => [r.repo, r.issues])).toEqual([['private', 2]])
    expect(cap?.byRepo[0]?.queuedHours).toBeCloseTo(cap?.queuedHours ?? Number.NaN, 9)
    expect(shown.queueByReason.find((r) => r.kind === 'memory')?.byRepo.map((r) => r.repo)).toEqual(['app'])
    expect(JSON.stringify(shown.queueByReason)).not.toMatch(/"(api|web)"/)
    // every figure but the names is the model's own
    expect(shown.queueByReason.map((r) => r.queuedHours)).toEqual(model.queueByReason.map((r) => r.queuedHours))
    // the waits by repo: a work repo's name goes, its waits and ms are summed under the redacted name
    expect(JSON.stringify(shown.slotWait)).not.toMatch(/"(alpha|beta)"/)
    expect(shown.slotWait.byRepo.map((r) => r.repo)).toEqual(['private'])
    expect(shown.slotWait.byRepo[0]?.waits).toBe(model.slotWait.byRepo.reduce((sum, r) => sum + r.waits, 0))
    expect(shown.slotWait.byRepo[0]?.totalMs).toBeCloseTo(
      model.slotWait.byRepo.reduce((sum, r) => sum + r.totalMs, 0),
      6,
    )
    expect(shown.slotWait.byRepo[0]?.p50Ms).toBeNull()
    expect(shown.slotWait.byReason).toEqual(model.slotWait.byReason)
    // a work repo's lead and its steps are left out: the fixture has such rows, and no name of one stays in the response
    expect(model.leadCosts.some((l) => l.repo !== 'app')).toBe(true)
    expect(model.topSteps.some((s) => s.name.split(' ')[0] !== 'app')).toBe(true)
    expect(shown.leadCosts).toEqual(model.leadCosts.filter((l) => l.repo === 'app'))
    expect(shown.topSteps).toEqual(model.topSteps.filter((s) => s.name.split(' ')[0] === 'app'))
    expect(JSON.stringify(shown)).not.toMatch(/"(alpha|beta|api|web)[ "]/)
  })

  test('a step host: its start, how much slower than the mini, and its phases by total', async () => {
    const empty = await startTestCluster()
    try {
      await migrate(empty.sql, await loadMigrations())
      const at = t('11-05T10:00')
      const run = (
        name: string,
        host: string | null,
        ms: number,
        exit: number,
        phases: Record<string, unknown> | null,
      ) =>
        empty.sql`INSERT INTO factory.step_costs (at, name, host, duration_ms, wait_ms, exit_code, phases)
          VALUES (${at}, ${name}, ${host}, ${ms}, 0, ${exit}, ${phases === null ? null : JSON.stringify(phases)}::text::jsonb)`
      await run('a unit', null, 100, 0, null)
      await run('a unit', null, 200, 0, null)
      await run('a unit', 'vps', 450, 0, { pushMs: 40, stepMs: 300, copy: 'kept' })
      await run('a unit', 'vps', 250, 0, { pushMs: 20, stepMs: 100 })
      await run('a unit', 'vps', 9999, 1, null) // a red run is no overhead
      await run('only there', 'vps', 500, 0, null) // never ran on the mini
      const model = CapacityLoopModel.parse(
        await readCapacityLoop(empty.sql, { now: NOW, days: DAYS, constants, stepHosts: ['vps', 'second'] }),
      )
      const [vps, second] = model.stepHosts ?? []
      // the start: 450 - 300 and 250 - 100; slower than the mini by 450 - 150 and 250 - 150
      expect(vps).toMatchObject({
        name: 'vps',
        runs: 4,
        startRuns: 2,
        medianStartMs: 150,
        slowerRuns: 2,
        medianSlowerThanMiniMs: 200,
      })
      expect(vps?.phases).toEqual([
        { phase: 'step', runs: 2, medianMs: 200, totalMs: 400 },
        { phase: 'push', runs: 2, medianMs: 30, totalMs: 60 },
      ])
      expect(second).toMatchObject({ medianStartMs: null, medianSlowerThanMiniMs: null, startRuns: 0, phases: [] })
    } finally {
      await empty.stop()
    }
  })

  test('a slow host with a small start reads both figures, as machine-use does', async () => {
    const empty = await startTestCluster()
    try {
      await migrate(empty.sql, await loadMigrations())
      const run = (host: string | null, minutes: number, stepMinutes: number | null) =>
        empty.sql`INSERT INTO factory.step_costs (at, name, host, duration_ms, wait_ms, exit_code, phases)
          VALUES (${t('11-05T10:00')}, 'app unit', ${host}, ${minutes * 60_000}, 0, 0,
            ${stepMinutes === null ? null : JSON.stringify({ stepMs: stepMinutes * 60_000 })}::text::jsonb)`
      await run(null, 10, null)
      await run('vps', 20, 19)
      const model = CapacityLoopModel.parse(
        await readCapacityLoop(empty.sql, { now: NOW, days: DAYS, constants, stepHosts: ['vps'] }),
      )
      expect(model.stepHosts?.[0]).toMatchObject({ medianStartMs: 60_000, medianSlowerThanMiniMs: 600_000 })
    } finally {
      await empty.stop()
    }
  })

  test('lists where each step of an admitted project stands off the mini, and why', async () => {
    const own = await startTestCluster()
    try {
      await migrate(own.sql, await loadMigrations())
      const project = {
        apiVersion: 'factory/v2',
        name: 'p',
        steps: {
          unit: { make: 'test', remote: true },
          lint: { make: 'lint' },
          types: { make: 'types' },
          stay: { make: 'stay', remote: false },
          sim: { make: 'sim', needs: ['apple'] },
          shy: { make: 'shy' },
          'ios-apple': { make: 'ios' },
        },
      }
      await own.sql`
        INSERT INTO factory.planning_projects (name, repo, source, project)
        VALUES ('p', '/src/p', 'file', ${JSON.stringify(project)}::text::jsonb),
               ('q', '/src/q', 'file', ${JSON.stringify({ ...project, name: 'q' })}::text::jsonb)`
      const run = (name: string, at: string, host: string | null, disagreed = false) =>
        own.sql`
          INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host, disagreed, disagreed_with)
          VALUES (${new Date(at)}, ${name}, '/src/p', 900, 1, 1000, 0, 0, ${host}, ${disagreed || null}, ${disagreed ? 'vps' : null})`
      await run('p lint', '2026-11-06T10:00:00Z', 'vps')
      await run('p lint', '2026-11-06T11:00:00Z', 'beta')
      await run('p types', '2026-11-06T10:00:00Z', 'vps')
      for (const day of ['04', '05', '06']) await run('p shy', `2026-11-${day}T10:00:00Z`, null, true)
      // a run off the mini that wrote files holds the step on the mini at once, with the files named
      await own.sql`
        INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host, disagreed, disagreed_with, disagreement)
        VALUES (${new Date('2026-11-06T10:00:00Z')}, 'p built', '/src/p', 900, 1, 1000, 0, 0, NULL, true, 'vps',
          ${JSON.stringify({ tests: [], tail: null, wrote: ['dist/a.js'] })}::text::jsonb)`
      // three reds in a week on an older step image hold nothing: the step is on trial again
      for (const day of ['04', '05', '06'])
        await own.sql`
          INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, disagreed, disagreed_with, disagreement)
          VALUES (${new Date(`2026-11-${day}T10:00:00Z`)}, 'p old', '/src/p', 1000, 0, 0, true, 'vps',
            ${JSON.stringify({ tests: [], tail: 'red', imageRevision: STEP_IMAGE_REVISION - 1 })}::text::jsonb)`
      // a step the project does not name is listed once it has run off the mini
      await run('p scratch', '2026-11-06T10:00:00Z', 'vps')
      // names that only ran on the mini are listed too, with what their newest run said when no host was weighed for them
      await run('p fresh', '2026-11-06T10:00:00Z', null)
      await run('p-app-e2e', '2026-11-06T10:00:00Z', null)
      await run('p shots', '2026-11-06T10:00:00Z', null)
      await own.sql`
        INSERT INTO factory.step_placements (at, name, host, reason, why)
        VALUES (${new Date('2026-11-06T10:00:00Z')}, 'p shots', 'mini', 'stays', 'the command names /opt/x, outside the worktree')`
      const model = CapacityLoopModel.parse(
        await readCapacityLoop(own.sql, { now: NOW, days: DAYS, constants, stepProjects: ['p'] }),
      )
      expect(model.stepStandings?.find((s) => s.step === 'p shots')).toMatchObject({
        state: 'mini-only',
        why: 'the command names /opt/x, outside the worktree',
      })
      expect(model.stepStandings?.find((s) => s.step === 'p-app-e2e')?.why).toContain('not named')
      expect(model.stepStandings?.map((s) => [s.step, s.state])).toEqual([
        ['p built', 'mini-only'],
        ['p fresh', 'trial'],
        ['p ios-apple', 'mini-only'],
        ['p lint', 'proven'],
        ['p old', 'trial'],
        ['p scratch', 'trial'],
        ['p shots', 'mini-only'],
        ['p shy', 'mini-only'],
        ['p sim', 'mini-only'],
        ['p stay', 'mini-only'],
        ['p types', 'trial'],
        ['p unit', 'proven'],
        ['p-app-e2e', 'mini-only'],
      ])
      expect(model.stepStandings?.find((s) => s.step === 'p types')?.why).toBe('1 of 2 green runs off the mini')
      expect(model.stepStandings?.find((s) => s.step === 'p built')?.why).toContain(
        'wrote files off the mini (dist/a.js)',
      )
      expect(model.stepStandings?.find((s) => s.step === 'p stay')?.why).toContain('remote: false')
      expect(model.stepStandings?.find((s) => s.step === 'p shy')?.why).toContain('3 times within a week')
      // a warm box, named or by `*`, keeps no run that wrote files: the hold those runs gave goes
      for (const boxProjects of [['p'], ['*']]) {
        const boxed = CapacityLoopModel.parse(
          await readCapacityLoop(own.sql, { now: NOW, days: DAYS, constants, stepProjects: ['p'], boxProjects }),
        )
        expect(boxed.stepStandings?.find((s) => s.step === 'p built')?.why).not.toContain('wrote files')
      }
      // a native step is never held for 30 days: three reds leave it proven, a fresh one benches it until a time
      const mac = { make: 'check', needs: ['mac'], native: true }
      await own.sql`
        INSERT INTO factory.planning_projects (name, repo, source, project)
        VALUES ('m', '/src/m', 'file',
          ${JSON.stringify({ ...project, name: 'm', steps: { old: mac, fresh: mac } })}::text::jsonb)`
      const red = (name: string, at: string) =>
        own.sql`
          INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, disagreed, disagreed_with)
          VALUES (${new Date(at)}, ${name}, '/src/m', 1000, 0, 0, true, 'macbook')`
      for (const day of ['04', '05', '06']) await red('m old', `2026-11-${day}T10:00:00Z`)
      await red('m fresh', '2026-11-07T11:50:00Z')
      const native = CapacityLoopModel.parse(
        await readCapacityLoop(own.sql, { now: NOW, days: DAYS, constants, stepProjects: ['m'] }),
      )
      expect(native.stepStandings?.map((s) => [s.step, s.state])).toEqual([
        ['m fresh', 'benched'],
        ['m old', 'proven'],
      ])
      expect(native.stepStandings?.[0]?.why).toContain('held off it until')
      // no admitted project: no list
      const none = CapacityLoopModel.parse(await readCapacityLoop(own.sql, { now: NOW, days: DAYS, constants }))
      expect(none.stepStandings).toBeUndefined()
    } finally {
      await own.stop()
    }
  })

  test('an empty database answers zeros and nulls, never an error', async () => {
    const empty = await startTestCluster()
    try {
      await migrate(empty.sql, await loadMigrations())
      const model = CapacityLoopModel.parse(await readCapacityLoop(empty.sql, { now: NOW, days: 1, constants }))
      expect(model.throughput.total).toBe(0)
      expect(model.slotWait).toMatchObject({ n: 0, p50Ms: null, p90Ms: null, byReason: [], byRepo: [] })
      expect(model.topSteps).toEqual([])
      expect(model.leadCosts).toEqual([])
      expect(model.reaped).toMatchObject({ total: 0, newest: [] })
    } finally {
      await empty.stop()
    }
  })
})
