import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg-shared'
import { postgresIntakeStore } from '../../src/adapters/intake/store.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { SCREEN_BATCH } from '../../src/domains/intake/screen.ts'
import { readNeeds } from '../../src/read/needs.ts'

/** Which quarantined signals the screen loop picks up, and what leaves Needs you once a screening decided: over a real Postgres. */
let db: TestCluster
const NOW = new Date('2026-11-13T08:00:00Z')
const HOUR = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR)

beforeAll(async () => {
  db = await startTestCluster()
})
afterAll(() => db.stop())
beforeEach(async () => {
  await db.sql`DROP SCHEMA IF EXISTS factory CASCADE`
  await migrate(db.sql, await loadMigrations())
})

async function hold(
  id: string,
  receivedAt: Date,
  screening: { at?: Date; attempts?: number; retry?: Date; note?: string } = {},
) {
  await db.sql`INSERT INTO factory.intake_signals
    (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, screened_at, screen_attempts, screen_retry_at, screen_note)
    VALUES (${id}, 'github', 'remark', 'github', 'outside', 'ntfy-mac', ${`fp-${id}`}, ${`Title ${id}`}, 'a stranger asks', ${receivedAt}, 'held',
      ${screening.at ?? null}, ${screening.attempts ?? 0}, ${screening.retry ?? null}, ${screening.at ? (screening.note ?? 'unclear') : null})`
}

const due = async (): Promise<string[]> => {
  const rows = await postgresIntakeStore(db.sql).screenable(NOW, SCREEN_BATCH)
  return rows.map((row) => row.id)
}

test('every held signal is picked up at any age, however many calls failed, one left before the first look decided included', async () => {
  await hold('young_new', ago(2))
  await hold('old_new', ago(100))
  await hold('failed_many', ago(5), { attempts: 40 })
  // left by the screen before every look decided: decided now
  await hold('old_leave', ago(120), { at: ago(119) })
  // a failed call backs off
  await hold('backoff', ago(5), { retry: new Date(NOW.getTime() + HOUR) })
  expect(await due()).toEqual(['old_leave', 'old_new', 'failed_many', 'young_new'])
})

test('a quarantined signal that a screening promoted or dismissed is no longer a need', async () => {
  await hold('held', ago(100), { at: ago(99) })
  expect((await readNeeds(db.sql, NOW)).items.map((item) => item.kind)).toEqual(['held_signal'])
  await db.sql`UPDATE factory.intake_signals SET state = 'dismissed', dismissed_at = ${NOW}, dismissed_by = 'judge', dismissed_reason = 'no known project' WHERE id = 'held'`
  expect((await readNeeds(db.sql, NOW)).items).toEqual([])
})

test('the lead findings are read by SQL: held, agent trust, no alert, oldest first, whatever else is held before them', async () => {
  const agent = (id: string, receivedAt: Date, alert: string | null = null) =>
    db.sql`INSERT INTO factory.intake_signals
      (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, alert)
      VALUES (${id}, 'agent:vps', 'request', 'factory', 'agent', 'chat', ${`fp-${id}`}, ${`Title ${id}`}, 'a finding', ${receivedAt}, 'held',
        ${alert}::text::jsonb)`
  await hold('outside_first', ago(300))
  await agent('lead_new', ago(10))
  await agent('lead_old', ago(50))
  await agent('lead_alert', ago(30), JSON.stringify({ subject: 's', event: 'e', status: 'down', facts: {} }))
  const rows = await postgresIntakeStore(db.sql).heldFromAgents(10)
  expect(rows.map((row) => row.id)).toEqual(['lead_old', 'lead_new'])
})
