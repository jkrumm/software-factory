import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { RetroModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import { throughputPass } from '../../src/app/loops/throughput.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { LoopStore } from '../../src/app/loops/stores.ts'
import { retroText } from '../../src/domains/improve/retro.ts'
import { ok } from '../../src/kernel/result.ts'
import { readRetro } from '../../src/read/retro.ts'
import { readRetroSettings } from '../../src/read/retro-settings.ts'
import { readIssueFates, readWindowFacts } from '../../src/read/throughput-loop.ts'

/**
 * The owner's settings (`leads:`, a lane's cap, the switch, a priority) are no finder's to change: the throughput loop files
 * nothing for a cap that binds while seats idle, and the weekly retro reads the same facts to recommend. Real Postgres.
 */
let db: TestCluster
const NOW = new Date('2026-11-18T12:00:00Z')
const MINUTE = 60_000
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * MINUTE)
const WEEK = { from: ago(7 * 24 * 60), to: NOW }
const uow: UnitOfWork<{ loops: LoopStore }> = {
  run: (work) => work({ loops: postgresLoopStore(db.sql) }),
  inTransaction: () => false,
}

let n = 0
async function queued(project: string, kind: string, minutes: number, lane?: string) {
  n++
  const id = `issue_${5000 + n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${project}, 'queued', 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${n}`}, ${id}, ${`k_${n}`}, 'filed', ${{ ...(lane ? { lane } : {}) }}::jsonb, 'factory', ${ago(minutes)}, 'applied', 1, 'queued')`
  await db.sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at)
    VALUES (${id}, ${project}, ${kind}, 'queued', ${ago(minutes)})`
}

beforeAll(async () => {
  db = await startTestCluster()
  await migrate(db.sql, await loadMigrations())
  for (const [name, project] of [
    ['shutterflow', { leads: 2 }],
    ['iris', { leads: 64, lanes: { apple: { leads: 1, memoryMib: null } } }],
    ['lifted', { leads: 64 }],
  ] as const) {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, 'file', ${project}::jsonb)`
  }
  // 90 sampled minutes with 8 of 10 seats idle, then 30 with none free
  for (let i = 1; i <= 120; i++) {
    await db.sql`INSERT INTO factory.host_samples (at, seats, leads) VALUES (${ago(i)}, 10, ${i <= 90 ? 2 : 10})`
  }
  await queued('shutterflow', 'claim', 120)
  await queued('shutterflow', 'claim', 60)
  await queued('iris', 'lane', 45, 'apple')
  // a lane the project does not cap (any more), and a cap since lifted: no setting to name
  await queued('iris', 'lane', 100, 'free')
  await queued('lifted', 'claim', 100)
  await queued('shutterflow', 'memory', 180)
})
afterAll(() => db.stop())

describe('the throughput loop and the owner’s settings', () => {
  test('a binding cap, a claim wait and a lane wait file nothing; a memory wait still files', async () => {
    const filed: { title: string; repo: string }[] = []
    const result = await throughputPass({
      uow,
      clock: { now: () => NOW },
      tenants: { project: 'dotfiles', budgetMib: 6144 },
      projects: async () =>
        ['shutterflow', 'iris', 'lifted', 'software-factory'].map((project) => ({
          project,
          repo: project,
          peakMib: null,
        })),
      facts: (window, options) => readWindowFacts(db.sql, { ...window, ...options }),
      fates: (ids) => readIssueFates(db.sql, ids),
      file: (async (body: { title: string; repo?: string }) => {
        filed.push({ title: body.title, repo: body.repo ?? '' })
        return ok({ outcome: 'filed', detail: 'filed', issue: 'issue_1', signal: 'sig_1', reason: null })
      }) as never,
    })
    expect(result.ok && result.value.notes).toEqual([])
    expect(filed).toEqual([
      {
        title: 'Throughput: cut the time Issues wait queued for host memory in software-factory',
        repo: 'software-factory',
      },
    ])
  })
})

describe('the weekly retro and the owner’s settings', () => {
  const settings = [
    { project: 'shutterflow', lane: null, cap: 2, bindingMinutes: 90, issues: 2, seatsFree: 8 },
    { project: 'iris', lane: 'apple', cap: 1, bindingMinutes: 45, issues: 1, seatsFree: 8 },
  ]

  test('the facts carry each cap that bound while seats idled, with its minutes, Issues and seats', async () => {
    expect(await readRetroSettings(db.sql, WEEK)).toEqual(settings)
    const model = RetroModel.parse(await readRetro(db.sql, { now: NOW, days: 7, checkReadTimeoutMs: 60_000 }))
    expect(model.settings).toEqual(settings)
  })

  test('the minutes before the counting epoch are not counted', async () => {
    const counted = await readRetroSettings(db.sql, WEEK, ago(30))
    expect(counted.map((s) => [s.project, s.bindingMinutes])).toEqual([
      ['iris', 30],
      ['shutterflow', 30],
    ])
  })

  test('the text has the lead write them in the Report and forbids a signal against the four settings', () => {
    const text = retroText({ to: NOW.toISOString(), days: 7 })
    expect(text).toContain('"Owner\'s settings"')
    expect(text).toContain('Never file a signal that changes any of these four')
    for (const setting of ['`leads:`', 'a lane’s cap', 'the switch (`factory queue set`)', 'a priority'])
      expect(text).toContain(setting)
  })
})
