import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { MachinesModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { postgresLeadStore } from '../../src/adapters/leads/store.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import type { HostLeads } from '../../src/kernel/step-hosts.ts'
import { readMachines, redactMachines, type StepHostReading } from '../../src/read/machines.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-30T12:00:00Z')

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
})
afterAll(() => db.stop())
beforeEach(async () => {
  await sql`DELETE FROM factory.lead_finalizations`
  await sql`DELETE FROM factory.lead_attempts`
})

const attempt = (issue: string, host: string | null, gone: Date | null) => sql`
  INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, host, gone_at)
  VALUES (${issue}, 1, ${`factory/${issue}`}, ${NOW}, ${host}, ${gone})`

const leads: HostLeads = {
  atMost: 2,
  projects: ['open-app', 'closed-app'],
  accounts: ['iu'],
  seats: null,
  silenceMinutes: 20,
}

const host = (name: string, takes: HostLeads | null): StepHostReading => ({
  name,
  kind: 'server',
  answer: null,
  memoryPressureLine: 5,
  leads: takes,
  link: takes && { up: true, since: NOW },
})

const read = () =>
  readMachines(sql, {
    now: NOW,
    mini: { load: 1, loadCeiling: 12, slots: 3 },
    hosts: [host('vps', leads), host('plain', null)],
  })

let filed = 0
async function issue(): Promise<string> {
  const id = `issue_${++filed}`
  await sql`INSERT INTO factory.issues (id, repo, state, version, attempt) VALUES (${id}, 'open-app', 'working', 1, 1)`
  return id
}

test('a live attempt on a host is listed there; a gone one and one of a closed Issue are not', async () => {
  const live = await issue()
  await attempt(live, 'vps', null)
  await attempt(await issue(), 'vps', NOW)
  await attempt(await issue(), null, null)
  // a lead that finished normally: its Issue closes and nothing sets gone_at
  const closed = await issue()
  await attempt(closed, 'vps', null)
  await sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = ${closed}`
  const model = MachinesModel.parse(await read())
  expect(model.machines.map((m) => [m.name, m.leads?.issues ?? null])).toEqual([
    ['mini', null],
    ['vps', [live]],
    ['plain', null],
  ])
  expect(model.machines[1]?.leads).toEqual({
    ...leads,
    projects: [...leads.projects],
    accounts: ['iu'],
    seats: null,
    issues: [live],
    link: { up: true, since: NOW.toISOString() },
  })
  const stored = await sql.begin((tx) => postgresLeadStore(tx).attempt(live as never, 1))
  expect(stored?.host).toBe('vps')
})

test('an attempt whose terminals are closed, or that is finalized, is on no machine', async () => {
  // moved off the host: the Issue queues again on the same attempt, and nothing sets gone_at
  const closing = await issue()
  await attempt(closing, 'vps', null)
  await sql`INSERT INTO factory.lead_finalizations (issue_id, attempt, claim_at) VALUES (${closing}, 1, ${NOW})`
  const moved = await issue()
  await attempt(moved, 'vps', null)
  await sql`INSERT INTO factory.lead_finalizations (issue_id, attempt, terminals_at) VALUES (${moved}, 1, ${NOW})`
  const finalized = await issue()
  await attempt(finalized, 'vps', null)
  await sql`INSERT INTO factory.lead_finalizations (issue_id, attempt, done_at) VALUES (${finalized}, 1, ${NOW})`
  await sql`UPDATE factory.lead_attempts SET started_at = ${NOW}, program = 'claude'`
  const model = MachinesModel.parse(await read())
  expect(model.machines[1]?.leads?.issues).toEqual([closing])
  expect(model.machines[1]?.leadSeats).toEqual({ running: 1, atMost: 2 })
  const counted = await sql.begin((tx) =>
    postgresLeadStore(tx).runningOn('claude', { issue: 'issue_0' as never, attempt: 0 }),
  )
  expect(counted).toBe(1)
})

test('an attempt of a queued Issue, or one a later attempt replaced, is on no machine', async () => {
  const queued = await issue()
  await attempt(queued, 'vps', null)
  await sql`UPDATE factory.issues SET state = 'queued' WHERE id = ${queued}`
  const replaced = await issue()
  await attempt(replaced, 'vps', null)
  await sql`UPDATE factory.issues SET attempt = 2 WHERE id = ${replaced}`
  await sql`UPDATE factory.lead_attempts SET started_at = ${NOW}`
  const model = MachinesModel.parse(await read())
  expect(model.machines[1]?.leads?.issues).toEqual([])
  expect(model.machines[1]?.leadSeats).toEqual({ running: 0, atMost: 2 })
})

test('each machine counts its running leads against its ceiling', async () => {
  const running = async (host: string | null) => {
    const id = await issue()
    await attempt(id, host, null)
    await sql`UPDATE factory.lead_attempts SET started_at = ${NOW} WHERE issue_id = ${id}`
    return id
  }
  await running('vps')
  await running('vps')
  await running(null)
  // asleep: on the machine, and not running
  const asleep = await running(null)
  await sql`UPDATE factory.lead_attempts SET dormant_at = ${NOW} WHERE issue_id = ${asleep}`
  const model = MachinesModel.parse(await read())
  expect(model.machines.map((m) => [m.name, m.leadSeats])).toEqual([
    ['mini', { running: 1, atMost: null }],
    ['vps', { running: 2, atMost: 2 }],
    ['plain', null],
  ])
})

test('the column never holds the word mini', async () => {
  const id = await issue()
  await expect((async () => await attempt(id, 'mini', null))()).rejects.toThrow()
})

test('anyone but the owner reads no account id and no closed project name', async () => {
  const redacted = MachinesModel.parse(redactMachines(await read(), [{ name: 'open-app', repo: 'open-app' }]))
  expect(redacted.machines[1]?.leads).toMatchObject({ projects: ['open-app'], accounts: null })
  expect(JSON.stringify(redacted)).not.toContain('closed-app')
})
