import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DoneModel, UPKEEP_CLASSES } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { defaultFrom } from '../../src/read/done.ts'
import { loadProjects } from '../../src/read/project-page.ts'
import { readShipSplit } from '../../src/read/ship-split.ts'

/** `GET /v1/done`: a fixed window, totals equal to the ship split's, no visit marker read or moved, work titles redacted for the read token. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-12-06T12:00:00Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

let db: TestCluster
let app: ReturnType<typeof createApp>
let events = 0

async function event(
  id: string,
  version: number,
  kind: string,
  at: Date,
  from: string | null,
  to: string,
  outcome: string | null,
) {
  events += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_${events}`}, ${id}, ${`key_${events}`}, ${kind}, '{}'::jsonb, 'factory', ${at}, 'applied', ${version}, ${from}, ${to}, ${outcome})`
}

/** An Issue filed with `origin` and closed `hoursAgo` hours before NOW; `regressedAt` adds a regression of its Watch before the close. */
async function closed(
  id: string,
  repo: string,
  origin: string,
  hoursAgo: number,
  o: { outcome?: string; regressedAt?: number } = {},
) {
  const outcome = o.outcome ?? 'done'
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES (${id}, ${repo}, 'closed', 3, ${outcome})`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_f${id}`}, ${id}, ${`key_f${id}`}, 'filed', ${JSON.stringify({ repo, title: `Plain title ${id.replace('issue_', 'n')}`, kind: 'feature', origin })}::text::jsonb, 'factory', ${ago(400)}, 'applied', 1, 'queued')`
  if (o.regressedAt !== undefined) await event(id, 2, 'regressed', ago(o.regressedAt), 'working', 'working', null)
  await event(id, 3, 'closed', ago(hoursAgo), 'working', 'closed', outcome)
}

const planRow = (project: string, key: string, id: string) =>
  db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES (${project}, ${key}, ${id}, ${ago(400)})`

const get = async (query: string, token: string) => {
  const response = await app.handle(
    new Request(`http://localhost/v1/done${query}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  return response
}
const done = async (query: string, token = TOKENS.owner) => {
  const response = await get(query, token)
  expect(response.status).toBe(200)
  return DoneModel.parse(await response.json())
}
const window = (from: Date, to: Date) => `?from=${from.toISOString()}&to=${to.toISOString()}`
const dir = mkdtempSync(join(tmpdir(), 'done-'))
const visitRows = async () => JSON.stringify(await db.sql`SELECT * FROM factory.console_visit`)

beforeAll(async () => {
  db = await startMigratedCluster()
  const productsFile = join(dir, 'products.json')
  writeFileSync(productsFile, JSON.stringify({ products: [{ name: 'platform', repos: ['app', 'lib'] }] }))
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    done: { sql: db.sql, productsFile, now: () => NOW },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb, ${JSON.stringify({ rows: [{ key: 'adopt', issue: 2 }] })}::text::jsonb),
    ('lib', '/src/lib', 'file', '{}'::jsonb, NULL),
    ('work-app', '/work/app', 'file', '{"work": true}'::jsonb, NULL)`

  await closed('issue_1', 'app', 'factory', 5) // plan row-1
  await planRow('app', 'row-1', 'issue_1')
  await closed('issue_2', 'app', 'you', 4, { outcome: 'healed' }) // adopted by the row 'adopt'
  await closed('issue_3', 'lib', 'factory', 3) // plan row-3, another project of the same product
  await planRow('lib', 'row-3', 'issue_3')
  await closed('issue_4', 'app', 'factory', 6) // a hygiene finding
  await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at) VALUES ('issue_4', 'hygiene', 'app', 'c', 'k-4', ${ago(400)})`
  await closed('issue_5', 'app', 'application', 2) // an alert
  await closed('issue_6', 'app', 'you', 7, { outcome: 'dropped' })
  await closed('issue_7', 'app', 'you', 100) // before the window
  await closed('issue_8', 'work-app', 'factory', 1) // a work repo's plan row
  await planRow('work-app', 'row-8', 'issue_8')
  await closed('issue_9', 'app', 'github', 7.5, { regressedAt: 8 }) // shipped, then its Watch regressed
  await closed('issue_10', 'app', 'you', 0.5) // closes late in the window
  await closed('issue_11', '/elsewhere/x', 'you', 3) // no project
})
afterAll(async () => {
  await db.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('totals are planned plus upkeep, and equal the ship split of the same window', async () => {
  const answer = await done(window(ago(24), NOW))
  expect(answer.from).toBe(ago(24).toISOString())
  expect(answer.to).toBe(NOW.toISOString())
  expect(answer.totals).toEqual({ shipped: 8, dropped: 1, failed: 1 })
  expect(answer.totals.shipped).toBe(answer.planned.length + answer.upkeep.count)
  expect(answer.planned.map((line) => [line.product, line.project, line.row, line.issue])).toEqual([
    ['platform', 'app', 'row-1', 'issue_1'],
    ['platform', 'app', 'adopt', 'issue_2'],
    ['platform', 'lib', 'row-3', 'issue_3'],
    ['work-app', 'work-app', 'row-8', 'issue_8'],
  ])
  expect(answer.planned[0]?.title).toBe('Plain title n1')
  expect(answer.upkeep.count).toBe(4)
  expect(answer.upkeep.byClass).toMatchObject({ hygiene: 1, alerts: 1, outside: 1, you: 1 })
  expect(Object.keys(answer.upkeep.byClass).sort()).toEqual([...UPKEEP_CLASSES].sort())

  const split = await readShipSplit(db.sql, { now: NOW, days: 1, projects: await loadProjects(db.sql) })
  expect(answer.planned.length).toBe(split.projects.reduce((n, p) => n + p.planned, 0))
  for (const name of UPKEEP_CLASSES)
    expect(answer.upkeep.byClass[name]).toBe(split.projects.reduce((n, p) => n + p.upkeep[name], 0))
})

test('a window ending before now excludes later closes, and dropped and failed count apart from shipped', async () => {
  const earlier = await done(window(ago(24), ago(1.25)))
  expect(earlier.to).toBe(ago(1.25).toISOString())
  // issue_8 (1 h ago) and issue_10 (30 min ago) closed after the window
  expect(earlier.planned.map((line) => line.issue)).toEqual(['issue_1', 'issue_2', 'issue_3'])
  expect(earlier.totals).toEqual({ shipped: 6, dropped: 1, failed: 1 })
  // a window that holds only the dropped close
  const dropped = await done(window(ago(7.2), ago(6.8)))
  expect(dropped.totals).toEqual({ shipped: 0, dropped: 1, failed: 0 })
  // the regression alone, before its Issue closed
  const failed = await done(window(ago(8.2), ago(7.9)))
  expect(failed.totals).toEqual({ shipped: 0, dropped: 0, failed: 1 })
})

test('the work repo title is redacted for the read token, the lines stay', async () => {
  const owner = await done(window(ago(24), NOW))
  const read = await done(window(ago(24), NOW), TOKENS.read)
  expect(owner.planned.find((line) => line.issue === 'issue_8')?.title).toBe('Plain title n8')
  expect(read.planned.find((line) => line.issue === 'issue_8')?.title).toBe('Work in a private repository')
  expect(read.planned.find((line) => line.issue === 'issue_1')?.title).toBe('Plain title n1')
  expect(read.totals).toEqual(owner.totals)
  expect(JSON.stringify(read)).not.toContain('Plain title n8')
})

test('two reads with the owner token leave console_visit identical, and the default window is 07:00 yesterday', async () => {
  await db.sql`INSERT INTO factory.console_visit (seen_at, since_at) VALUES (${ago(2)}, ${ago(30)})`
  const before = await visitRows()
  const first = await done('')
  const second = await done('')
  expect(await visitRows()).toBe(before)
  expect(second).toEqual(first)
  expect(first.from).toBe(defaultFrom(NOW).toISOString())
  expect(new Date(first.from).getHours()).toBe(7)
  expect(first.to).toBe(NOW.toISOString())
})

test('a window the caller cannot mean is refused', async () => {
  expect((await get(window(NOW, ago(1)), TOKENS.owner)).status).toBe(422)
  expect((await get(`?to=${new Date(NOW.getTime() + 3_600_000).toISOString()}`, TOKENS.owner)).status).toBe(422)
  expect((await get(`?from=${ago(24 * 40).toISOString()}`, TOKENS.owner)).status).toBe(422)
  expect((await get('?from=never', TOKENS.owner)).status).toBe(422)
})
