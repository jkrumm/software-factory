import { afterAll, beforeAll, expect, test } from 'bun:test'
import { emptyUpkeep, UPKEEP_CLASSES, type UpkeepCounts } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { insertFolderRow } from '../support/folder-rows.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { readProjectGroups } from '../../src/read/project-groups.ts'
import { loadProjects } from '../../src/read/project-page.ts'
import { readProjectIndex } from '../../src/read/project-index.ts'
import { readShipSplit } from '../../src/read/ship-split.ts'

/** `readShipSplit`: for every project, planned plus the upkeep classes is the project index's `done7d`, and each Issue is counted once, in its own class and UTC day. */
const NOW = new Date('2026-12-06T12:00:00Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

let db: TestCluster
let events = 0

async function filed(id: string, repo: string, origin: string | null) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES (${id}, ${repo}, 'working', 1, NULL)`
  await event(
    id,
    1,
    'filed',
    ago(400),
    { repo, title: id, kind: 'feature', ...(origin === null ? {} : { origin }) },
    null,
    'queued',
  )
}

async function event(
  id: string,
  version: number,
  kind: string,
  at: Date,
  payload: Record<string, unknown>,
  from: string | null,
  to: string,
  outcome: string | null = null,
) {
  events += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_${events}`}, ${id}, ${`key_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${from}, ${to}, ${outcome})`
}

/** An Issue filed with `origin` and closed `hoursAgo` hours before NOW. */
async function closed(id: string, repo: string, origin: string | null, hoursAgo: number, outcome = 'done') {
  await filed(id, repo, origin)
  await event(id, 2, 'closed', ago(hoursAgo), {}, 'working', 'closed', outcome)
  await db.sql`UPDATE factory.issues SET state = 'closed', outcome = ${outcome}, version = 2 WHERE id = ${id}`
}

const finder = (id: string, loop: string) =>
  db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at) VALUES (${id}, ${loop}, 'app', 'c', ${`k-${id}`}, ${ago(400)})`

const only = (counts: Partial<UpkeepCounts>): UpkeepCounts => ({ ...emptyUpkeep(), ...counts })

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb, ${JSON.stringify({ rows: [{ key: 'adopt', issue: 2 }] })}::text::jsonb),
    ('lib', '/src/lib', 'file', '{}'::jsonb, NULL)`

  await closed('issue_1', 'app', 'factory', 26) // a plan row's filed Issue
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'row-1', 'issue_1', ${ago(400)})`
  await closed('issue_2', 'app', 'you', 26, 'healed') // adopted by a row
  await closed('issue_3', 'app', 'factory', 50) // a hygiene finding
  await finder('issue_3', 'hygiene')
  await closed('issue_4', 'app', 'factory', 50) // a friction finding
  await finder('issue_4', 'friction')
  await closed('issue_5', 'app', 'application', 74) // an alert
  await closed('issue_6', 'app', 'you', 74) // the owner's
  await closed('issue_7', 'app', 'factory', 98) // a lead's follow-up
  await closed('issue_8', 'app', 'you', 30, 'dropped') // never counts
  await closed('issue_9', 'app', 'github', 120)
  await closed('issue_10', 'app', 'you', 240) // before the window
  await closed('issue_11', 'app', null, 1) // no origin on record
  await closed('issue_12', 'lib', 'factory', 144) // a plan row's, in another project
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('lib', 'row-12', 'issue_12', ${ago(400)})`
  await closed('issue_13', 'lib', 'factory', 144) // a throughput finding
  await finder('issue_13', 'throughput')
  await closed('issue_14', '/elsewhere/x', 'you', 5) // no project
  await closed('issue_15', 'lib', 'factory', 3, 'cancelled') // not shipped
})

afterAll(async () => {
  await db.stop()
})

test('every Issue is counted once, planned or in one upkeep class, by its UTC day', async () => {
  const split = await readShipSplit(db.sql, { now: NOW, days: 7, projects: await loadProjects(db.sql) })
  expect(split.days).toEqual([
    '2026-11-29',
    '2026-11-30',
    '2026-12-01',
    '2026-12-02',
    '2026-12-03',
    '2026-12-04',
    '2026-12-05',
    '2026-12-06',
  ])
  const app = split.projects.find((p) => p.project === 'app')
  const lib = split.projects.find((p) => p.project === 'lib')
  expect(app?.planned).toBe(2)
  expect(app?.upkeep).toEqual(only({ hygiene: 1, friction: 1, alerts: 1, you: 1, leads: 1, outside: 1, other: 1 }))
  expect(lib?.planned).toBe(1)
  expect(lib?.upkeep).toEqual(only({ throughput: 1 }))
  // issue_1 and issue_2 closed 26 h before NOW: the 5th; issue_11 an hour before: the 6th
  const day = (name: string, date: string) => app?.days.find((d) => d.day === date)?.[name as 'planned']
  expect(day('planned', '2026-12-05')).toBe(2)
  expect(app?.days.find((d) => d.day === '2026-12-06')?.upkeep.other).toBe(1)
  for (const project of split.projects) {
    expect(project.days.map((d) => d.day)).toEqual(split.days)
    expect(project.planned).toBe(project.days.reduce((n, d) => n + d.planned, 0))
  }
  expect(UPKEEP_CLASSES.every((c) => app?.upkeep[c] !== undefined)).toBe(true)
})

test('a done folder row that adopts the Issue counts as the same planned row', async () => {
  const read = async () => readShipSplit(db.sql, { now: NOW, days: 7, projects: await loadProjects(db.sql) })
  const legacy = await read()
  await db.sql`UPDATE factory.planning_projects SET plan = NULL WHERE name = 'app'`
  await insertFolderRow(db.sql, { project: 'app', key: 'adopt', head: { issue: 2 } })
  expect(await read()).toEqual(legacy)
})

test('each calendar week counts its shipped Issues by who can see the change, the last ship speaking', async () => {
  const shippedAs = (id: string, version: number, payload: Record<string, unknown>) =>
    event(id, version, 'shipped', ago(400), payload, 'closed', 'closed')
  await shippedAs('issue_1', 3, { seenBy: 'others' })
  await shippedAs('issue_2', 3, { seenBy: 'him' })
  await shippedAs('issue_3', 3, { seenBy: 'library' })
  await shippedAs('issue_4', 3, { seenBy: 'agents' })
  await shippedAs('issue_5', 3, { seenBy: 'others' })
  await shippedAs('issue_5', 4, { seenBy: 'nobody', seenByFrom: 'code' })
  await shippedAs('issue_6', 3, {})

  const split = await readShipSplit(db.sql, { now: NOW, days: 7, projects: await loadProjects(db.sql) })
  const app = split.projects.find((p) => p.project === 'app')
  // NOW is Sunday 6 December: the window starts on the Sunday before, so it reaches into two weeks
  expect(app?.weeks.map((w) => w.week)).toEqual(['2026-11-23', '2026-11-30'])
  expect(app?.weeks[1]).toEqual({
    week: '2026-11-30',
    seen: { others: 1, him: 1, library: 1, agents: 1, nobody: 1, notSaid: 4 },
    seenByCode: 1,
  })
  expect(app?.weeks[0]?.seen).toEqual({ others: 0, him: 0, library: 0, agents: 0, nobody: 0, notSaid: 0 })
  // the same by day: each day's words add up to its ships, the days to the weeks
  const total = (counts: object) => Object.values(counts).reduce<number>((sum, n) => sum + Number(n), 0)
  for (const day of app?.days ?? []) expect(total(day.seen)).toBe(day.planned + total(day.upkeep))
  expect(app?.days.reduce((sum, day) => sum + day.seen.others, 0)).toBe(
    app?.weeks.reduce((sum, week) => sum + week.seen.others, 0),
  )
})

test('went counts the same changes by product and undertaking, a count per day', async () => {
  const projects = await loadProjects(db.sql)
  const productOf = (project: string) => ({ name: project === 'lib' ? 'Library' : 'App', project })
  const split = await readShipSplit(db.sql, { now: NOW, days: 7, projects, productOf })
  const total = (name: string) =>
    split.went.filter((row) => row.product === name).reduce((n, row) => n + row.counts.reduce((a, b) => a + b, 0), 0)
  expect([total('App'), total('Library')]).toEqual([9, 2])
  expect(split.went.every((row) => row.counts.length === split.days.length)).toBe(true)
  expect(split.went.map((row) => row.project).toSorted()).toContain('lib')
  expect((await readShipSplit(db.sql, { now: NOW, days: 7, projects })).went).toEqual([])
})

test('planned plus the upkeep classes is the project index done7d, per project', async () => {
  const projects = await loadProjects(db.sql)
  const split = await readShipSplit(db.sql, { now: NOW, days: 7, projects })
  const index = await readProjectIndex(db.sql, { now: NOW, groups: await readProjectGroups(undefined) })
  expect(index.projects.length).toBe(2)
  for (const row of index.projects) {
    const own = split.projects.find((p) => p.project === row.name)
    const sum = (own?.planned ?? 0) + Object.values(own?.upkeep ?? {}).reduce((n, c) => n + c, 0)
    expect(sum).toBe(row.counts.done7d)
  }
  expect(index.projects.find((p) => p.name === 'app')?.counts.done7d).toBe(9)
})
