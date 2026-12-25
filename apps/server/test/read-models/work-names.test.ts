import { afterAll, beforeAll, expect, test } from 'bun:test'
import { KpiModel, NeedsModel, RetroModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { ok } from '../../src/kernel/result.ts'

/**
 * The retro, the KPIs and the needs behind the real auth plugin: a work project whose name (`secretco`) and words (`SECRET`,
 * `monitor-x`) are marked stays out of the read token's bodies, and in the owner's.
 */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const json = (value: unknown): string => JSON.stringify(value)

let db: TestCluster
let app: ReturnType<typeof createApp>

const read = async (path: string, token: string): Promise<string> => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  expect(response.status).toBe(200)
  return response.text()
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project, synced_at) VALUES
    ('open-app', '/src/open-app', 'file', '{}'::jsonb, ${NOW}),
    ('secretco', '/src/secretco', 'defaults', '{"leads":1}'::jsonb, ${NOW})`
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES
    ('issue_1', 'secretco', 'closed', 'done', 4), ('issue_2', 'secretco', 'queued', NULL, 2)`
  let n = 0
  const event = (issue: string, version: number, kind: string, at: Date, to: string) => sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${++n}`}, ${issue}, ${`key_${n}`}, ${kind}, ${json({ title: 'SECRET title', origin: 'you' })}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${to})`
  await event('issue_1', 1, 'filed', ago(100), 'settling')
  await event('issue_1', 2, 'settled', ago(99), 'queued')
  await event('issue_1', 3, 'admitted', ago(98), 'working')
  await event('issue_1', 4, 'closed', ago(50), 'closed')
  await event('issue_2', 1, 'filed', ago(30), 'settling')
  await event('issue_2', 2, 'settled', ago(29), 'queued')
  // an account had room while issue_2 was queued, and the owner's cap and a drain held it
  await sql`INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok, five_hour_used, weekly_used)
    VALUES ('me', ${new Date(ago(20).getTime() + 60_000)}, true, true, 10, 20)`
  await sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at) VALUES
    ('issue_2', 'secretco', 'claim', 'm', ${ago(20)}, ${ago(19)}), ('issue_2', 'secretco', 'drain', 'm', ${ago(19)}, ${ago(18)})`
  await sql`INSERT INTO factory.host_samples (at, load, leads, queued, seats, load_ceiling)
    VALUES (${new Date(ago(20).getTime() + 60_000)}, 1, 1, 1, 3, 8)`
  // CI: a counted run of the closed Issue's repo, and the step that puts it into the build
  await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, queued_at, started_at, finished_at, conclusion)
    VALUES ('secretco', 1, 'CI', 'pull_request', 'topic', 'abc', ${ago(61)}, ${ago(61)}, ${ago(60)}, 'success')`
  await sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms)
    VALUES (${ago(60)}, 'secretco make check', '/work/secretco', 60000, 0)`
  // the owner's taste: a verdict, an annotation and a Decision answer
  await sql`INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
    VALUES ('artifact_1', 'a1', 'issue_1', 'spec', 'SECRET spec', 'markdown', 'lead', ${ago(80)})`
  await sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
    VALUES ('artifact_1', 1, 'r1', 'blob', 'sha', 1, ${ago(80)})`
  await sql`INSERT INTO factory.verdicts (artifact_id, revision, key, verdict, note, at)
    VALUES ('artifact_1', 1, 'v1', 'changes', 'SECRET note', ${ago(70)})`
  await sql`INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, comment, author, at)
    VALUES ('annotation_1', 'n1', 'artifact_1', 1, 'SECRET quote', NULL, 'SECRET comment', 'owner', ${ago(69)})`
  await sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at, answer, settled_by, answered_at)
    VALUES ('decision_1', 'd1', 'issue_1', 'secretco', 1, 'SECRET question', 'SECRET recommendation', 'checked', '[]'::jsonb,
      '{"consequence":"x","default":null,"waitMinutes":null}'::jsonb, ${ago(66)}, 'SECRET answer', 'owner', ${ago(65)})`
  // signals with no repo: one the screen dismissed that came back, one held with a monitor no route names
  const signal = (id: string, at: Date, state: string, extra: { dismissed?: Date; issue?: string } = {}) => sql`
    INSERT INTO factory.intake_signals
    (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id, dismissed_reason, dismissed_by, dismissed_at, screened_at)
    VALUES (${id}, ${`k_${id}`}, 'outside', 'feedback', 'feedback', 'outside', NULL, 'fp', 'SECRET signal title', 'SECRET signal text', ${at},
      ${state}, ${extra.issue ?? null}, ${extra.dismissed ? 'SECRET reason' : null}, ${extra.dismissed ? 'screen' : null},
      ${extra.dismissed ?? null}, ${extra.dismissed ?? null})`
  await signal('signal_1', ago(90), 'dismissed', { dismissed: ago(89) })
  await signal('signal_2', ago(40), 'filed', { issue: 'issue_2' })
  await sql`INSERT INTO factory.intake_signals
    (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, alert)
    VALUES ('signal_3', 'k3', 'kuma', 'feedback', 'feedback', 'outside', NULL, 'fp3', 'SECRET held title', 'SECRET held text', ${ago(2)},
      'held', ${json({ monitor: 'monitor-x', facts: { unrouted: 'true' } })}::text::jsonb)`
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql,
      now: () => NOW,
      ciTimes: () => Promise.resolve(ok({ runs: [], truncated: false })),
      capacityConstants: {
        loadCeiling: 8,
        slots: 2,
        slotExtraLoad: 12,
        reaperGraceMs: 300_000,
        swapoutCeilingMb: 2048,
        swapCeilingPct: 80,
        loadPerCore: 3,
        cores: 12,
      },
    },
  })
}, 60_000)
afterAll(() => db.stop())

test('retro: the read token gets no name and no word of a work project', async () => {
  const owner = RetroModel.parse(JSON.parse(await read('/v1/retro', TOKENS.owner)))
  // the fixture reaches every part this test is about
  expect(owner.settings.map((s) => s.project)).toEqual(['secretco'])
  expect(owner.drain.repos).toEqual(['secretco'])
  expect(owner.build.repos.map((r) => r.repo)).toContain('secretco')
  expect(owner.taste.verdicts).toHaveLength(1)
  expect(owner.taste.decisions).toHaveLength(1)
  expect(owner.taste.annotations).toHaveLength(1)
  expect(json(owner.workers)).toContain('SECRET signal title')

  const body = await read('/v1/retro', TOKENS.read)
  expect(body).not.toMatch(/secretco|SECRET|monitor-x/)
  const model = RetroModel.parse(JSON.parse(body))
  expect(model.taste.verdicts.map((v) => v.repo)).toEqual(['private'])
  expect(model.drain.hours).toBe(owner.drain.hours)
})

test('KPIs: the parts of work repos are one nameless part for the read token, from the same kept run', async () => {
  const partsOf = (body: string) =>
    KpiModel.parse(JSON.parse(body))
      .kpis.flatMap((k) => [...k.parts, ...k.beside])
      .filter((p) => /^(repo|room_wait|ci_runs|ci_failed):/.test(p.key))
  const owner = partsOf(await read('/v1/kpis', TOKENS.owner))
  expect(owner.map((p) => p.key)).toEqual(expect.arrayContaining(['room_wait:secretco', 'ci_runs:secretco']))
  const body = await read('/v1/kpis', TOKENS.read)
  expect(body).not.toMatch(/secretco|SECRET/)
  expect(partsOf(body).map(({ key, value }) => [key, value])).toEqual(
    owner.map(({ key, value }) => [key.replace('secretco', 'private'), value]),
  )
})

test('needs: a signal with no repo shows the read token no word and no unrouted monitor', async () => {
  const owner = NeedsModel.parse(JSON.parse(await read('/v1/needs', TOKENS.owner)))
  expect(owner.items.find((i) => i.id === 'signal_3')?.unrouted?.monitor).toBe('monitor-x')

  const body = await read('/v1/needs', TOKENS.read)
  expect(body).not.toMatch(/SECRET|monitor-x/)
  const held = NeedsModel.parse(JSON.parse(body)).items.find((i) => i.id === 'signal_3')
  expect(held).toMatchObject({ redacted: true, unrouted: null })
})
