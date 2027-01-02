import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PacketModel, THROUGHPUT_PACKET_TOKEN_CAP } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { packetReader } from '../../src/compose-packet.ts'
import { tokensOf } from '../../src/read/packet.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-28T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const DAY = 24

let db: TestCluster
let serial = 0

async function issue(n: number, repo: string, state: string, closedHoursAgo?: number) {
  const id = `issue_${n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome)
    VALUES (${id}, ${repo}, ${state}, 1, ${closedHoursAgo === undefined ? null : 'done'})`
  if (closedHoursAgo === undefined) return
  serial += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${serial}`}, ${id}, ${`k${serial}`}, 'closed', '{}'::jsonb, 'factory', ${ago(closedHoursAgo)},
      'applied', 1, 'closed')`
}

async function step(
  hoursAgo: number,
  repo: string,
  name: string,
  over: Partial<{ wait: number; cpu: number; host: string; branch: string }> = {},
) {
  const [row] =
    await db.sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, cpu_seconds, host, branch, exit_code)
    VALUES (${ago(hoursAgo)}, ${name}, ${`/src/${repo}`}, 60000, ${over.wait ?? 0}, ${over.cpu ?? 0}, ${over.host ?? null},
      ${over.branch ?? null}, 0) RETURNING id`
  return row.id as number
}

async function seed(): Promise<void> {
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('alpha', '/src/alpha', 'file', '{}'::jsonb), ('work-repo-1', '/src/work-repo-1', 'file', '{"work": true}'::jsonb)`

  await issue(1, 'alpha', 'queued')
  await issue(2, 'alpha', 'closed', 0.5)
  await issue(3, 'alpha', 'closed', DAY + 0.5)
  await issue(4, 'alpha', 'closed', DAY + 0.6)

  await sql`INSERT INTO factory.limit_cures (issue_id, limit_kind, by, at) VALUES ('issue_1', 'memory', 'owner', ${ago(5)})`
  await sql`INSERT INTO factory.limit_now (kind, since, figures, seen_at)
    VALUES ('memory', ${ago(2)}, ${{ proof: [], places: null, second: null }}, ${ago(0.02)})`
  for (const [hours, kind, figure] of [
    [1, 'memory', 93],
    [2, 'accounts', 40],
    [DAY + 1, 'ci', 40],
  ] as const)
    await sql`INSERT INTO factory.limit_hours (hour, kind, figure, unit, rule_version) VALUES (${ago(hours)}, ${kind}, ${figure}, 'sets', 1)`

  for (const [hours, running, aim] of [
    [0.02, 6, 8],
    [DAY + 0.5, 3, 8],
  ] as const)
    await sql`INSERT INTO factory.slot_shadow (at, live_slots, live_max, aim_slots, holders, waiters, swap_growing, reason, lead_aim, leads_running)
      VALUES (${ago(hours)}, 4, 6, 4, 1, 0, false, 'quiet', ${aim}, ${running})`
  for (const [hours, total] of [
    [0.05, 7],
    [DAY + 0.05, 2],
  ] as const) {
    await sql`INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${ago(hours)}, 'total', '', ${total}, ${total}), (${ago(hours)}, 'memory', 'alpha', ${total}, ${total})`
  }

  for (const [hours, name, ms] of [
    [0.5, 'check', 600_000],
    [0.5, 'iris-apple', 3_600_000],
    [DAY + 0.5, 'check', 1_200_000],
  ] as const)
    await sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split, host)
      VALUES (${ago(hours)}, ${name}, 'granted', ${ms}, ${{ slots: ms }}, 'mini')`

  await step(1, 'alpha', 'factory-1-1 check', { wait: 300_000, cpu: 3600 })
  await step(1.1, 'alpha', 'e2e', { cpu: 3600, host: 'away-host' })
  await step(DAY + 1, 'alpha', 'check', { wait: 60_000, cpu: 7200 })
  await step(1, 'work-repo-1', 'SECRET step', { wait: 900_000, cpu: 100 })
  await step(1, 'nowhere', 'stray', { wait: 1000 })
  await sql`INSERT INTO factory.step_host_samples (host, at, answered, offering) VALUES ('away-host', ${ago(1)}, true, true)`

  // 'flaky one' is red then green on three commits, in an open repo and in a work repo
  let run = 100
  for (const repo of ['alpha', 'work-repo-1'])
    for (const commit of [1, 2, 3]) {
      const name = repo === 'alpha' ? 'flaky one' : 'SECRET test'
      for (const [hours, conclusion] of [
        [3 * DAY + 1, 'failure'],
        [3 * DAY, 'success'],
      ] as const) {
        run += 1
        await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, tested_sha, queued_at, started_at,
            finished_at, conclusion)
          VALUES (${repo}, ${run}, 'ci', 'push', ${`c${commit}`}, ${`c${commit}`}, ${ago(hours)}, ${ago(hours)}, ${ago(hours)},
            ${conclusion})`
        if (conclusion === 'failure')
          await sql`INSERT INTO factory.ci_failed_tests (repo, run_id, run_attempt, job, file, name)
            VALUES (${repo}, ${run}, 1, 'unit', 'a.test.ts', ${name})`
      }
    }

  for (const [hours, idle] of [
    [0.5, 40],
    [1.5, 70],
  ] as const)
    await sql`INSERT INTO factory.host_samples (at, load, cpu_idle_pct, pressure_level, swap_used_bytes)
      VALUES (${ago(hours)}, 8, ${idle}, 2, 2000000000)`
  await sql`INSERT INTO factory.host_class_samples (at, class, footprint_mib, procs) VALUES (${ago(0.5)}, 'lead', 2048, 1), (${ago(1.5)}, 'lead', 1024, 1)`
  await sql`INSERT INTO factory.host_process_samples (at, pid, ppid, name, class, footprint_mib, why)
    VALUES (${ago(0.5)}, 1, 0, 'com.apple.Virtualization', 'system', 4096, 'top'), (${ago(1.5)}, 1, 0, 'com.apple.Virtualization', 'system', 3072, 'top')`

  for (const [id, hours, minutes, job] of [
    [1, 1, 30, 9],
    [2, DAY + 1, 10, 4],
    [3, 7 * DAY + 1, 20, 6],
  ] as const)
    await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, queued_at, started_at, finished_at, conclusion, job_minutes, slowest_job, slowest_job_minutes, jobs_read_at)
      VALUES ('alpha', ${id}, 'ci', 'pull_request', 'x', ${ago(hours)}, ${ago(hours - 0.05)}, ${ago(hours - 0.1)}, 'success', ${minutes}, 'unit', ${job}, ${NOW})`

  await sql`INSERT INTO factory.machine_changes (key, at, what, by, figure, before)
    VALUES ('c1', ${ago(2 * DAY)}, 'slot ceiling 6', 'owner', 'step wait', ${{ text: '900 min', value: 900, unit: 'min' }}),
      ('c2', ${ago(1)}, 'too young', 'owner', 'step wait', NULL)`
  await sql`INSERT INTO factory.machine_changes (key, at, what, by, figure, verdict, after, judged_at, first_verdict, first_after, first_judged_at)
    VALUES ('c3', ${ago(30 * DAY)}, 'lead aim 12', 'owner', 'swap', 'worse', ${{ text: '44 h' }}, ${ago(1)},
        'worked', ${{ text: '23 h' }}, ${ago(20 * DAY)}),
      ('c4', ${ago(9 * DAY)}, 'pace 5', 'owner', 'swap', 'worked', ${{ text: '3 GiB' }}, ${ago(8 * DAY)}, NULL, NULL, NULL)`
}

async function build() {
  const packet = await packetReader({ sql: db.sql, now: () => NOW, cap: 12 })({ member: 'throughput-manager' })
  if (!packet.ok) throw new Error(packet.error.detail)
  return PacketModel.parse(packet.value)
}

const sectionOf = (text: string, n: number): string =>
  text.split(/^## /m).find((part) => part.startsWith(`${n}. `)) ?? ''

beforeAll(async () => {
  db = await startMigratedCluster()
  await resetMigrated(db.sql)
  await seed()
})
afterAll(() => db.stop())

describe("the Throughput Manager's packet", () => {
  test('has ten sections under 6,900 tokens, the landing rules first', async () => {
    const packet = await build()
    expect(packet.cap).toBe(THROUGHPUT_PACKET_TOKEN_CAP)
    expect(tokensOf(packet.text)).toBeLessThanOrEqual(THROUGHPUT_PACKET_TOKEN_CAP)
    expect(packet.sections.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(packet.sections.reduce((sum, s) => sum + s.cap, 0)).toBe(THROUGHPUT_PACKET_TOKEN_CAP)
    expect(packet.text).not.toContain('unread')
  })

  test('gives each section its figure and the one before, and no words of a work repo', async () => {
    const { text } = await build()
    const has = (n: number, ...lines: string[]) => {
      for (const line of lines) expect(sectionOf(text, n)).toContain(line)
    }
    has(1, 'CI min per landed change, 24 h:', 'no repo with a batch or a cadence', 'muted finders: none')
    has(
      3,
      'now: memory',
      'cured by issue_1 (queued)',
      'memory 93 sets, cured by issue_1',
      'accounts 40 sets, no repair',
      'the 24 h before: ci 1',
    )
    has(
      4,
      'closed(done) 24 h: 1(1); before: 2(2)',
      '6/8; 1 h average 6, a day before 3',
      'queued by reason: 7: memory 7; a day before: 2: memory 2',
    )
    has(
      5,
      'wait on the mini 24 h: 10 min (slots 10); before: 20 min',
      'step CPU off the mini 24 h: ',
      'away-host 23 (24)',
      'alpha check 5 (1)',
    )
    has(6, 'idle 40%', 'the hour before: idle 70%', 'lead 2 (1)', 'com.apple.Virtualization [system] 4 (3)')
    has(7, 'alpha: a.test.ts > flaky one: on 3 commits')
    has(
      8,
      'CI min per landed change, 48 h, all repos:',
      '(target 8)',
      'no repo is over its CI target without a repair',
      'alpha: 1 runs (1), 30 min (10)',
      'unit 9 min (unit 6 min)',
    )
    has(
      9,
      'slot ceiling 6; step wait, before 900 min',
      'read again, worse: lead aim 12; swap, worked at 23 h, now 44 h',
      'judge again, is it still so: pace 5; swap, before not recorded, worked at 3 GiB',
    )
    expect(sectionOf(text, 9)).not.toContain('too young')
    expect(text).not.toContain('SECRET')
  })

  test('prints unread for a failing source and leaves the other sections whole', async () => {
    const whole = await build()
    await db.sql`ALTER TABLE factory.ci_runs RENAME TO ci_runs_gone`
    try {
      const { text } = await build()
      for (const n of [1, 7, 8]) expect(sectionOf(text, n)).toContain('unread')
      for (const n of [3, 4, 5, 6, 9]) expect(sectionOf(text, n)).toBe(sectionOf(whole.text, n))
    } finally {
      await db.sql`ALTER TABLE factory.ci_runs_gone RENAME TO ci_runs`
    }
  })
})
