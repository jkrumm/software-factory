import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  emptyWorkCounts,
  openOfCounts,
  ProjectHygieneModel,
  ProjectIndexModel,
  ProjectPageModel,
  ProjectSetupModel,
} from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { JUDGMENT_PREFIX, NO_REF as LOOP_NO_REF } from '../../src/domains/hygiene/hygiene.ts'
import { PROBES } from '../../src/domains/hygiene/hygiene-model.ts'
import { NO_LEAD_CAP, oldestFindingAt } from '../../src/read/project-index.ts'
import { BUILT_IN_PROBES, DOCUMENT_PREFIX, NO_REF, passOf } from '../../src/read/project-page.ts'
import { DEFAULT_LEADS } from '@software-factory/contract/project'

/** `GET /v1/projects`, `/v1/projects/:name` and `/v1/projects/:name/hygiene`: every figure equals the stored facts, and a work project is not found for the read token. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const T0 = new Date('2026-11-16T12:00:00Z')
const ago = (hours: number) => new Date(T0.getTime() - hours * 3_600_000)

let db: TestCluster
let app: ReturnType<typeof createApp>
let keys = 0

const call = (path: string, token: string) =>
  app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))
const get = async (path: string, token = TOKENS.owner) => {
  const response = await call(path, token)
  expect(response.status).toBe(200)
  return response.json()
}

async function issue(id: string, repo: string, title: string, state: string, at: Date, outcome: string | null = null) {
  const wait = state === 'waiting' ? 'decision' : null
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome, wait_reason) VALUES (${id}, ${repo}, ${state}, 1, ${outcome}, ${wait})`
  await event(id, 1, 'filed', at, {
    payload: { repo, title, kind: 'feature', origin: 'you' },
    to: state,
    ...(outcome === null ? {} : { outcome }),
  })
}

async function event(
  issueId: string,
  version: number,
  kind: string,
  at: Date,
  o: { payload?: unknown; outcome?: string; to?: string } = {},
) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, outcome)
    VALUES (${`event_${++keys}`}, ${issueId}, ${`key_${keys}`}, ${kind}, ${JSON.stringify(o.payload ?? {})}::text::jsonb, 'factory', ${at},
      'applied', ${version}, ${o.to ?? 'queued'}, ${o.outcome ?? null})`
}

const project = {
  leads: 3,
  lanes: { apple: { leads: 1 } },
  slots: { run: '45m' },
  checks: { fast: 'make check-fast', full: 'make check', ci: true },
  deploy: {
    mode: 'make',
    hold: '30m',
    targets: [{ name: 'prod', host: 'macmini', verify: 'make verify' }],
    probes: [{ name: 'health', http: 'https://example.com/health' }],
  },
  hygiene: {
    check: false,
    reason: 'needs a lab',
    skip: [{ probe: 'browser', reason: 'no UI' }],
    probes: [{ name: 'bundle', target: 'bundle-size' }],
  },
  signals: { github: {}, kuma: {} },
}

const groupsFile = join(mkdtempSync(join(tmpdir(), 'project-groups-')), 'groups.json')
writeFileSync(
  groupsFile,
  JSON.stringify({
    fallback: 'OTHER',
    groups: [
      { label: 'TOOLING', members: ['open-app'] },
      { label: 'WORK', paths: ['work-app'] },
    ],
  }),
)

beforeAll(async () => {
  db = await startMigratedCluster()
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => T0, projectGroupsFile: groupsFile },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at) VALUES
    ('open-app', '/src/open-app', 'file', ${JSON.stringify(project)}::text::jsonb, '{"version":1,"rows":[{"key":"a"},{"key":"b","issue":7},{"key":"c"}]}'::jsonb, 'master', ${ago(1)}),
    ('work-app', '/src/work-app', 'file', '{"work":true}'::jsonb, NULL, 'main', ${ago(1)}),
    ('bare', '/src/bare', 'defaults', '{}'::jsonb, NULL, NULL, NULL),
    ('coded-app', '/src/coded-app', 'file', '{"work":true}'::jsonb, NULL, 'main', ${ago(1)})`

  await issue('issue_1', 'open-app', 'Working one', 'working', ago(2))
  await issue('issue_2', 'open-app', 'Waiting one', 'waiting', ago(3))
  await issue('issue_3', 'open-app', 'Queued one', 'queued', ago(1))
  await issue('issue_4', 'open-app', 'Held for Watch', 'watching', ago(5))
  // shipped: two in the last 7 days (today and 3 days ago), one in the 7 before, one older (not counted)
  await issue('issue_5', 'open-app', 'Shipped today', 'closed', ago(2), 'done')
  await issue('issue_6', 'open-app', 'Shipped earlier', 'closed', ago(80), 'healed')
  await issue('issue_7', 'open-app', 'Shipped last week', 'closed', ago(24 * 9), 'done')
  await issue('issue_8', 'open-app', 'Shipped long ago', 'closed', ago(24 * 20), 'done')
  await issue('issue_9', 'open-app', 'Dropped', 'closed', ago(10), 'dropped')
  await issue('issue_10', 'work-app', 'SECRET payroll export', 'working', ago(1))
  await event('issue_4', 2, 'regressed', ago(6), { payload: { watch: 1, detail: 'broke' }, to: 'waiting' })
  await db.sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at) VALUES ('issue_3', 'prod', ${ago(4)}, ${ago(3)})`
  // a lead started an hour after the Issue was filed; plan row a became issue_5 (closed), row b adopted issue_7 (closed)
  await event('issue_1', 2, 'admitted', ago(1), { to: 'working' })
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('open-app', 'a', 'issue_5', ${ago(3)})`
  // two rows the plan no longer names: one closed done (pruned, counted), one dropped (counted nowhere)
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('open-app', 'pruned', 'issue_8', ${ago(3)}), ('open-app', 'dropped-pruned', 'issue_9', ${ago(3)})`
  await db.sql`INSERT INTO factory.intake_door_routes (source, monitor, repo, quiet, last_event) VALUES
    ('kuma', 'open-app prod', 'open-app', 2, 'up'), ('kuma', 'other', 'work-app', 0, 'down')`

  const pass = (id: string, repo: string, at: Date, report: unknown, filed: unknown, over: unknown, failed: unknown) =>
    db.sql`INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed)
      VALUES (${id}, ${repo}, ${at}, 'abc123', ${JSON.stringify(report)}::text::jsonb,
        '{"outcome":"answered","attempts":1,"judgedAt":null,"reason":"read 3","findings":[]}'::jsonb,
        ${JSON.stringify(filed)}::text::jsonb, ${JSON.stringify(over)}::text::jsonb, ${JSON.stringify(failed)}::text::jsonb)`
  await pass(
    'hp_old',
    'open-app',
    ago(24 * 8),
    {
      ref: 'old',
      runs: [],
      findings: [{ probe: 'deps', key: 'deps', title: 'Hygiene: outdated', count: 3 }],
      stale: [],
      slop: [],
    },
    [],
    [],
    [],
  )
  await pass(
    'hp_new',
    '/src/open-app',
    ago(24),
    {
      ref: 'abc123',
      runs: [
        { probe: 'links', outcome: 'found', detail: 'links, 2s' },
        { probe: 'deps', outcome: 'clean', detail: 'deps, 5s' },
        { probe: 'probe', outcome: 'found', detail: 'bundle: make bundle-size, 3s, exit 1' },
      ],
      findings: [
        { probe: 'links', key: 'links:docs/a.md', title: 'Hygiene: broken links', count: 2 },
        { probe: 'probe', key: 'probe:bundle', title: 'Hygiene: project probe bundle is red', count: 1 },
        { probe: 'deps', key: 'deps', title: 'Hygiene: outdated', count: 3 },
      ],
      stale: [{}, {}],
      slop: [{}],
    },
    [
      { key: 'links:docs/a.md', title: 'Hygiene: broken links' },
      { key: 'judgment:docs/b.md', title: 'Stale doc b' },
    ],
    [{ key: 'probe:bundle', title: 'Hygiene: project probe bundle is red' }],
    [{ key: 'deps', reason: 'intake refused it' }],
  )
  // the store writes a pass's columns as a JSON string inside the jsonb (`${JSON.stringify(x)}::jsonb`): two full passes that raise `deps`
  // 5 and 1 days ago, a daily pass newer than both, and a regression whose Issue closed
  const stored = (id: string, at: Date, scope: string, findings: unknown[], unrun: unknown[] = []) =>
    db.sql`INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed)
      VALUES (${id}, 'coded-app', ${at}, 'abc', ${JSON.stringify({ ref: 'abc', scope, runs: [{ probe: 'deps', outcome: findings.length > 0 ? 'found' : 'clean', detail: '' }, ...unrun], findings })}::jsonb,
        ${JSON.stringify({ outcome: 'answered', reason: '' })}::jsonb, ${JSON.stringify([])}::jsonb, ${JSON.stringify([])}::jsonb, ${JSON.stringify([])}::jsonb)`
  const deps = [{ probe: 'deps', key: 'deps', title: 'Hygiene: outdated', count: 2 }]
  await stored('hp_c1', ago(24 * 5), 'full', deps)
  await stored('hp_c2', ago(24), 'full', deps, [
    { probe: 'check', outcome: 'failed', detail: 'no test slot' },
    { probe: 'advisories', outcome: 'clean', detail: 'osv did not run', partlyRun: true },
  ])
  await stored('hp_c3', ago(2), 'daily', [])
  // a full pass that made no checkout ran nothing
  await db.sql`INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed)
    VALUES ('hp_c4', 'coded-app', ${ago(1)}, 'none', '{"ref":"none","scope":"full","runs":[],"findings":[]}'::jsonb,
      '{"outcome":"skipped","reason":"no checkout"}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`
  await issue('issue_11', 'coded-app', 'Healed', 'closed', ago(30), 'done')
  await event('issue_11', 2, 'regressed', ago(20), { to: 'waiting' })
  // a regression given up on healed nothing
  await issue('issue_15', 'coded-app', 'Given up', 'closed', ago(30), 'dropped')
  await event('issue_15', 2, 'regressed', ago(20), { to: 'waiting' })
  // still open: an incident 9 days old, and an Issue that first regressed 12 days ago and again today
  await issue('issue_12', 'coded-app', 'Old incident', 'working', ago(24 * 9))
  await db.sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at) VALUES ('issue_12', 'old', ${ago(24 * 9)}, ${ago(24 * 9)})`
  await issue('issue_13', 'coded-app', 'Regressed twice', 'waiting', ago(24 * 13))
  await event('issue_13', 2, 'regressed', ago(24 * 12), { to: 'waiting' })
  await event('issue_13', 3, 'regressed', ago(2), { to: 'waiting' })
})
afterAll(async () => {
  await db.stop()
  rmSync(dirname(groupsFile), { recursive: true, force: true })
})

test("the built-in probes and the judgment key prefix are the hygiene loop's", () => {
  expect([...BUILT_IN_PROBES]).toEqual(PROBES.filter((probe) => probe !== 'probe'))
  expect(DOCUMENT_PREFIX).toBe(JUDGMENT_PREFIX)
  expect(NO_REF).toBe(LOOP_NO_REF)
  expect(NO_LEAD_CAP).toBe(DEFAULT_LEADS)
})

test('the list counts the Issues and names the newest hygiene pass', async () => {
  const model = ProjectIndexModel.parse(await get('/v1/projects'))
  const open = model.projects.find((p) => p.name === 'open-app')
  expect(open?.counts.done7d).toBe(2)
  expect(open?.counts.work).toMatchObject({ running: 1, checking: 1, inWork: 2 })
  expect(openOfCounts(open?.counts.work ?? emptyWorkCounts())).toBe(4)
  expect(open?.work).toBe(false)
  // four findings, no probe failed; `deps` was already raised by the pass 8 days ago
  expect(open?.hygiene).toEqual({
    lastPassAt: ago(24).toISOString(),
    outcome: 'answered',
    findings: 4,
    notRun: 0,
    oldestFindingAt: ago(24 * 8).toISOString(),
  })
  expect(model.projects.find((p) => p.name === 'work-app')?.work).toBe(true)
  const bare = model.projects.find((p) => p.name === 'bare')
  expect(bare?.work).toBe(true)
  expect(bare?.hygiene).toEqual({
    lastPassAt: null,
    outcome: null,
    findings: 0,
    notRun: 0,
    oldestFindingAt: null,
  })
})

const codedRow = async () => {
  const model = ProjectIndexModel.parse(await get('/v1/projects'))
  const row = model.projects.find((p) => p.name === 'coded-app')
  if (!row) throw new Error('no coded-app')
  return row
}
const codedHygiene = async () => ProjectHygieneModel.parse(await get('/v1/projects/coded-app/hygiene'))
const codedPage = async () => ProjectPageModel.parse(await get('/v1/projects/coded-app'))

test('a pass the store wrote as a JSON string is read, and the finding stands since its first pass', async () => {
  expect((await codedRow()).hygiene).toMatchObject({ findings: 1, oldestFindingAt: ago(24 * 5).toISOString() })
})

test('a healed regression is counted nowhere; an open one is dated by its first regression, however old', async () => {
  expect((await codedPage()).production.regressions.map((r) => [r.id, r.at])).toEqual([
    ['issue_13', ago(24 * 12).toISOString()],
  ])
  // its Issue waits, so the fix is in work; a healed one gives neither a date nor a fix
  expect((await codedRow()).production).toMatchObject({
    regressionAt: ago(24 * 12).toISOString(),
    regressionFix: 'inWork',
  })
})

test('with several open regressions the fix furthest off is said, however new', async () => {
  await issue('issue_14', 'coded-app', 'Newer regression', 'queued', ago(24 * 2))
  await event('issue_14', 2, 'regressed', ago(3), { to: 'waiting' })
  expect((await codedRow()).production).toMatchObject({
    regressionAt: ago(24 * 12).toISOString(),
    regressionFix: 'notStarted',
  })
  await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = 'issue_14'`
  expect((await codedRow()).production.regressionFix).toBe('inWork')
})

test('the page says where an open problem stands and lists the regression that healed', async () => {
  const { production } = await codedPage()
  expect(production.regressions.map((r) => r.standing)).toEqual([{ count: 'inWork', reason: 'waits for you' }])
  expect(production.healed.map((r) => [r.id, r.closedAt])).toEqual([['issue_11', ago(30).toISOString()]])
})

test('each finding says since when it has stood and where its Issue stands', async () => {
  const [deps] = (await codedHygiene()).findings
  expect(deps).toMatchObject({ key: 'deps', since: ago(24 * 5).toISOString(), issue: null, issueStanding: null })
})

test('a 9 day old open incident shows on the table and on the project page', async () => {
  expect((await codedPage()).production.incidents.map((i) => [i.id, i.open])).toEqual([['issue_12', true]])
  expect((await codedRow()).production).toMatchObject({ incidents: 1, incidentAt: ago(24 * 9).toISOString() })
})

test('a daily pass and a pass with no checkout change no check: the newest full pass stands on all three reads', async () => {
  const [row, hygiene] = [await codedRow(), await codedHygiene()]
  expect(row.hygiene).toMatchObject({ lastPassAt: ago(24).toISOString(), outcome: 'answered', findings: 1 })
  expect(hygiene.checks).toEqual({ lastPassAt: ago(24).toISOString(), outcome: 'answered', findings: 1, notRun: 2 })
  expect(hygiene.lastPass).toMatchObject({ id: 'hp_c2', findings: 1 })
  expect(hygiene.findings.map((f) => f.key)).toEqual(['deps'])
  expect(hygiene.probes.find((p) => p.name === 'deps')).toMatchObject({ status: 'found', findings: 1 })
  expect(hygiene.passes[0]?.id).toBe('hp_c4')
  // the half that did not run is not Clean on the tab either
  expect(hygiene.probes.find((p) => p.name === 'advisories')).toMatchObject({ status: 'failed' })
})

test('a check that did not run is counted apart, not as a finding', async () => {
  expect((await codedRow()).hygiene).toMatchObject({ findings: 1, notRun: 2 })
})

test("the list groups by the owner's Herdr groups and carries what the table draws", async () => {
  const model = ProjectIndexModel.parse(await get('/v1/projects'))
  expect(model.groups).toEqual(['Tooling', 'Work', 'Other'])
  const row = (name: string) => {
    const found = model.projects.find((p) => p.name === name)
    if (!found) throw new Error(`no ${name}`)
    return found
  }
  expect(row('open-app').group).toBe('Tooling')
  expect(row('work-app').group).toBe('Work')
  expect(row('bare').group).toBe('Other')
  const open = row('open-app')
  // the newest ship ever is 2 h ago
  expect(open.shipped.lastAt).toBe(ago(2).toISOString())
  // the seeded Issues close in the event that files them: every cycle is 0; two shipped in 7 days (the dropped one is no cycle), one in the 7 before
  expect(open.cycle).toEqual({ ms: 0, n: 2, beforeMs: 0, beforeN: 1 })
  expect(open.queueWait).toEqual({ ms: 3_600_000, n: 1, beforeMs: null, beforeN: 0 })
  expect(open.production).toEqual({
    incidents: 1,
    incidentAt: ago(4).toISOString(),
    regressionAt: ago(6).toISOString(),
    regressionFix: expect.any(String),
  })
  expect(open.plan).toEqual({ done: 3, total: 4 })
  expect(open.leads).toEqual({ running: 1, cap: 3 })
  expect(row('bare').plan).toEqual({ done: 0, total: 0 })
  expect(row('bare').leads.cap).toBeNull()
})

test('the digest is null on every row, which an open Console page of the release before still parses', async () => {
  // the schema that page was built with is this one: the field stays in the contract, nullable, until the next change to it
  const model = ProjectIndexModel.parse(await get('/v1/projects'))
  expect(model.projects.map((p) => p.digest)).toEqual(model.projects.map(() => null))
})

test('the read token hears of no work project', async () => {
  const model = ProjectIndexModel.parse(await get('/v1/projects', TOKENS.read))
  expect(model.projects.map((p) => p.name)).toEqual(['open-app'])
  // Work holds only work-app and Other only bare (both work projects): their labels go too
  expect(model.groups).toEqual(['Tooling'])
  for (const path of ['/v1/projects/work-app', '/v1/projects/work-app/hygiene', '/v1/projects/bare']) {
    expect((await call(path, TOKENS.read)).status).toBe(404)
  }
  expect((await call('/v1/projects/work-app', TOKENS.owner)).status).toBe(200)
  expect((await call('/v1/projects/nothing', TOKENS.owner)).status).toBe(404)
  const page = ProjectPageModel.parse(await get('/v1/projects/open-app', TOKENS.read))
  expect(page.production.monitors).toEqual([])
})

test("the setup is the project.yaml in force as a form with the schema's descriptions, and as YAML", async () => {
  const setup = ProjectSetupModel.parse(await get('/v1/projects/open-app/setup'))
  expect(setup.project).toBe('open-app')
  const field = (path: string) => setup.fields.find((f) => f.path === path)
  expect(field('leads')).toMatchObject({ value: '3', isDefault: false })
  expect(field('leads')?.description).toContain('leads may work')
  expect(field('slots.run')).toMatchObject({ value: '45m', isDefault: false })
  expect(field('checks.fast')).toMatchObject({ value: 'make check-fast' })
  expect(field('deploy.hold')).toMatchObject({ value: '30m', isDefault: false })
  expect(field('deploy.hold')?.description).toContain('watched')
  expect(field('deploy.targets')?.value).toContain('verify: make verify')
  expect(field('lanes')?.value).toContain('apple')
  // a set key with keys of its own is those keys: the group stands for it
  expect(field('deploy')).toBeUndefined()
  expect(field('deploy.hold')).toMatchObject({ kind: 'time', label: 'Watch time', group: 'Deploy' })
  // a key the file does not set reads as unset and default; the dropped legacy keys are not part of the form
  expect(field('host')).toMatchObject({ value: '', isDefault: true })
  expect(field('jobs')).toBeUndefined()
  expect(setup.yaml).toContain('leads: 3')
  // a project with no runs still says how it ships
  expect(setup.shipping).toMatchObject({ repo: 'open-app', tests: { way: 'each' }, releases: { way: 'each' } })
  expect((await call('/v1/projects/work-app/setup', TOKENS.read)).status).toBe(404)
  expect((await call('/v1/projects/nothing/setup', TOKENS.owner)).status).toBe(404)
})

test('the page shows the shipped bars and the production facts', async () => {
  const page = ProjectPageModel.parse(await get('/v1/projects/open-app'))
  expect(page.branch).toBe('master')
  // 2 h ago and 80 h ago are in the last 7 days; 9 days ago is before; 20 days ago is out of both windows
  expect(page.shipped.days).toEqual([0, 0, 0, 1, 0, 0, 1])
  expect(page.shipped.before).toBe(1)
  expect(page.shipped.items.map((i) => i.id)).toEqual(['issue_5', 'issue_6'])
  expect(page.production.watching.map((i) => i.id)).toEqual(['issue_4'])
  expect(page.production.incidents).toEqual([
    {
      id: 'issue_3',
      title: 'Queued one',
      short: 'Queued one',
      kind: 'feature',
      openedAt: ago(4).toISOString(),
      open: true,
      standing: { count: 'notStarted', reason: 'next in line' },
    },
  ])
  expect(page.production.regressions.map((r) => r.id)).toEqual(['issue_4'])
  expect(page.production.monitors).toEqual([
    { source: 'kuma', monitor: 'open-app prod', lastEvent: 'up', quiet: 2, lastQuietAt: null },
  ])
})

test('the page shows what the merge windows of the last 7 days measured, and null when none was held', async () => {
  expect(ProjectPageModel.parse(await get('/v1/projects/open-app')).merge).toBeNull()
  const window = (requested: number, waited: number | null, held: number, exit: number) => {
    const at = (minutes: number) => new Date(ago(5).getTime() + (requested + minutes) * 60_000)
    return db.sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code) VALUES
      ('open-app', ${at(0)}, ${waited === null ? null : at(waited)}, ${at((waited ?? 0) + held)}, ${exit})`
  }
  await window(0, 2, 10, 0)
  await window(30, 4, 1, 1)
  await window(60, 30, 16, 0)
  // a call that never got the window, and one older than the 7 days
  await window(120, null, 5, 75)
  await window(-24 * 60 * 8, 50, 50, 0)
  expect(ProjectPageModel.parse(await get('/v1/projects/open-app')).merge).toEqual({
    days: 7,
    windows: 3,
    merges: 2,
    holdMedianMinutes: 10,
    waitMedianMinutes: 4,
    waitP90Minutes: 24.8,
  })
})

test('a path of the repo, or of a worktree below it, finds the project and names it', async () => {
  const page = ProjectPageModel.parse(
    await get(`/v1/projects/${encodeURIComponent('/src/open-app/.claude/worktrees/x')}`),
  )
  expect(page.name).toBe('open-app')
  expect(page.repo).toBe('/src/open-app')
  const hygiene = ProjectHygieneModel.parse(await get(`/v1/projects/${encodeURIComponent('/src/open-app')}/hygiene`))
  expect(hygiene.project).toBe('open-app')
})

test('the hygiene reads each probe, the newest pass and how each finding ended', async () => {
  const model = ProjectHygieneModel.parse(await get('/v1/projects/open-app/hygiene'))
  expect(model.skipCheck).toBe('needs a lab')
  const probe = (name: string) => model.probes.find((p) => p.name === name)
  expect(probe('check')).toMatchObject({ status: 'skipped', detail: 'needs a lab' })
  expect(probe('browser')).toMatchObject({ status: 'skipped', detail: 'no UI' })
  expect(probe('links')).toMatchObject({ status: 'found', findings: 1, detail: 'links, 2s' })
  expect(probe('deps')).toMatchObject({ status: 'clean', findings: 1 })
  expect(probe('retired')).toMatchObject({ status: 'never' })
  expect(probe('bundle')).toMatchObject({ declared: true, target: 'bundle-size', status: 'found', findings: 1 })
  // the built-in probes, the project's own and the document judgment: each row carries the catalogue's entry for it
  expect(model.probes.length).toBe(BUILT_IN_PROBES.length + 2)
  expect(model.probes.map((p) => p.catalogue.name)).toEqual([...BUILT_IN_PROBES, 'probe', 'judgment'])
  expect(probe('links')?.catalogue).toMatchObject({ enabled: 'on', cadence: 'daily', skippable: true })
  expect(probe('bundle')?.catalogue).toMatchObject({ name: 'probe', enabled: 'opt-in' })
  expect(probe('links')?.ranAt).toBe(ago(24).toISOString())
  expect(model.lastPass).toMatchObject({ id: 'hp_new', ref: 'abc123', findings: 4, filed: 2 })
  expect(model.checks.findings).toBe(model.findings.length)
  expect(model.documents).toEqual({ stale: 2, slop: 1 })
  const status = (key: string) => model.findings.find((f) => f.key === key)
  expect(status('links:docs/a.md')?.status).toBe('filed')
  expect(status('probe:bundle')?.status).toBe('left_out')
  expect(status('deps')).toMatchObject({ status: 'refused', reason: 'intake refused it' })
  expect(status('judgment:docs/b.md')).toMatchObject({ probe: 'document', status: 'filed', title: 'Stale doc b' })
  expect(model.passes.map((p) => p.id)).toEqual(['hp_new', 'hp_old'])
})

test('a project never swept lists its probes as never run', async () => {
  const model = ProjectHygieneModel.parse(await get('/v1/projects/work-app/hygiene'))
  expect(model.lastPass).toBeNull()
  expect(model.findings).toEqual([])
  expect(model.probes.every((p) => p.status === 'never')).toBe(true)
})

test('the oldest finding counts only the unbroken run of passes back from the newest that raised it', () => {
  const finding = (key: string) => ({ probe: 'deps', key, title: key, count: 1 })
  const newest = passOf({
    id: 'p3',
    repo: 'open-app',
    at: ago(24),
    ref: 'c',
    report: { runs: [], findings: [finding('deps'), finding('links')] },
    judgment: {},
    filed: [],
    over_budget: [],
    failed: [],
  })
  const earlier = [
    // `deps` stood 20 days ago, went away 10 days ago, and is back: its run starts after the gap
    { at: ago(24 * 20), keys: new Set(['deps']) },
    { at: ago(24 * 10), keys: new Set<string>() },
    // `links` stood without a break for the last 5 days
    { at: ago(24 * 5), keys: new Set(['deps', 'links']) },
    { at: ago(24 * 3), keys: new Set(['deps', 'links']) },
  ]
  expect(oldestFindingAt(newest, earlier)).toEqual(ago(24 * 5))
  expect(oldestFindingAt(newest, earlier.slice(0, 2))).toEqual(ago(24))
})

// last: it files a pass for a project the tests above read as never swept
test('a probe with a run a repo says the worst of them, so a member that cannot be read is never read as clean', async () => {
  const report = {
    ref: 'abc',
    scope: 'full',
    findings: [],
    runs: [
      { probe: 'dependabot', outcome: 'clean', detail: 'no open Dependabot pull request', covers: 'dependabot' },
      {
        probe: 'dependabot',
        outcome: 'failed',
        detail: 'repos/a: there is no such checkout',
        covers: 'dependabot:repos/a',
      },
    ],
  }
  await db.sql`INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed)
    VALUES ('hp_members', '/src/work-app', ${ago(1)}, 'abc', ${JSON.stringify(report)}::jsonb,
      '{"outcome":"skipped","reason":"named probes only"}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`
  const model = ProjectHygieneModel.parse(await get('/v1/projects/work-app/hygiene'))
  expect(model.probes.find((p) => p.name === 'dependabot')).toMatchObject({
    status: 'failed',
    detail: 'repos/a: there is no such checkout',
  })
})
