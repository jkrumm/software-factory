import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { FOLLOW_UP_ERRAND_NOTE, FollowUpsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { readFollowUps } from '../../src/read/follow-ups.ts'

/**
 * What the owner added after a ship, over a real Postgres. In `app`: a plan-row Issue (1) ships; the owner files issue 2 by
 * hand five hours later (with the note every filing carries), adds a note to it a day later, and the factory files issue 3
 * (not his). Issue 4 ships on day 9; his hand filing 5 two days later follows 4, the latest ship, not 1. A note on issue 1 itself
 * after its own ship is no follow-up of it. A note 20 days after the last ship is too late. Another repo's ship is no one's.
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-01T12:00:00Z')
const at = (day: number, hour = 0): Date => new Date(Date.UTC(2026, 10, day, hour))

let events = 0
async function event(
  issue: string,
  version: number,
  kind: string,
  when: Date,
  actor: string,
  payload: Record<string, unknown>,
) {
  events += 1
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${events}`}, ${issue}, ${`key_${events}`}, ${kind}, ${payload}, ${actor}, ${when}, 'applied', ${version},
      ${version === 1 ? null : 'working'}, 'working')`
}

async function filed(
  issue: string,
  repo: string,
  when: Date,
  origin: string,
  title: string,
  actor = 'owner',
  extra: Record<string, unknown> = {},
) {
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, ${repo}, 'working', 9)`
  await event(issue, 1, 'filed', when, actor, { repo, title, kind: 'feature', origin, ...extra })
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('work-app', '/src/work-app', 'defaults', '{}'::jsonb)`

  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('rows', '/src/rows', 'file', '{}'::jsonb)`

  await filed('issue_1', 'app', at(1), 'factory', 'Scan inbox', 'factory')
  await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'scan-inbox', 'issue_1', ${at(1)})`
  await event('issue_1', 2, 'shipped', at(2), 'lead', {})

  await filed('issue_2', 'app', at(2, 5), 'you', 'Split a stack')
  await event('issue_2', 2, 'noted', new Date(at(2, 5).getTime() + 3), 'owner', { text: 'why: the stack is one file' })
  await event('issue_2', 3, 'noted', at(3, 5), 'owner', { text: 'also deskew' })
  await event('issue_2', 4, 'noted', at(3, 6), 'factory', { text: 'the factory says' })
  await event('issue_2', 5, 'noted', at(3, 7), 'owner', { text: 'The owner did the Errand "Join a device": done' })

  await filed('issue_3', 'app', at(3), 'factory', 'A hygiene fix', 'factory')
  await event('issue_1', 3, 'noted', at(4), 'owner', { text: 'a word on the shipped Issue itself' })

  await filed('issue_4', 'app', at(10), 'factory', 'Second feature', 'factory')
  await event('issue_4', 2, 'shipped', at(11), 'lead', {})
  await filed('issue_5', 'app', at(13), 'you', 'Fix the second feature')
  await event('issue_5', 2, 'amended', at(14), 'owner', { reason: 'narrower', text: 'x' })
  // 18 days after the last ship, too late
  await event('issue_5', 3, 'noted', at(29, 12), 'owner', { text: 'much later' })

  await filed('issue_6', 'other', at(5), 'you', 'Another repo')
  await filed('issue_7', 'other', at(1), 'factory', 'Another ship', 'factory')
  await event('issue_7', 2, 'shipped', at(4), 'lead', {})
  await filed('issue_8', 'work-app', at(5), 'you', 'Work text')
  await filed('issue_9', 'work-app', at(1), 'factory', 'Work ship', 'factory')
  await event('issue_9', 2, 'shipped', at(3), 'lead', {})

  // ships no planning_filed_rows row names: the key comes from the filer's plan
  await filed('issue_10', 'rows', at(1), 'factory', 'Row of its own plan', 'factory', {
    filer: { plan: 'rows:own-row' },
  })
  await event('issue_10', 2, 'shipped', at(2), 'lead', {})
  await filed('issue_11', 'rows', at(3), 'you', 'After the own row')
  await filed('issue_12', 'rows', at(4), 'factory', 'Row of a work plan', 'factory', {
    filer: { plan: 'work-app:other-row' },
  })
  await event('issue_12', 2, 'shipped', at(5), 'lead', {})
  await filed('issue_13', 'rows', at(6), 'you', 'After the work row')
})
afterAll(() => db.stop())

const readMaybe = async (days = 30, repo = 'app', redact = false) => {
  const model = await readFollowUps(sql, { now: NOW, repo, days, redact })
  return model ? FollowUpsModel.parse(model) : null
}
const read = async (days = 30, repo = 'app'): Promise<FollowUpsModel> => {
  const model = await readMaybe(days, repo)
  if (!model) throw new Error(`no project ${repo}`)
  return model
}
const lines = (model: FollowUpsModel) =>
  model.entries.map((e) => [e.followUp.issue, e.followUp.act, e.followed.issue, e.hoursSinceShip, e.planRow])

describe('readFollowUps', () => {
  test("the Errand-note pattern matches the words the Errand close writes in the owner's name", async () => {
    const writer = await Bun.file(new URL('../../src/app/checkpoints.ts', import.meta.url)).text()
    const pattern = new RegExp(FOLLOW_UP_ERRAND_NOTE)
    expect(pattern.test('The owner did the Errand "x": done')).toBe(true)
    expect(pattern.test('The owner says the Errand "x" is not needed')).toBe(true)
    expect(writer).toContain('`The owner did the Errand "')
    expect(writer).toContain("'The owner says'} the Errand")
  })

  test('hand filings, notes and amendments after a ship, each against the latest ship before it', async () => {
    const model = await read()
    expect(lines(model)).toEqual([
      ['issue_5', 'amended', 'issue_4', 72, null],
      ['issue_5', 'filed', 'issue_4', 48, null],
      ['issue_2', 'noted', 'issue_1', 29, 'scan-inbox'],
      ['issue_2', 'filed', 'issue_1', 5, 'scan-inbox'],
    ])
    expect(model.entries[3]?.followUp).toMatchObject({ kind: 'feature', title: 'Split a stack' })
    expect(model.entries[3]?.followed).toMatchObject({ title: 'Scan inbox', shippedAt: at(2).toISOString() })
  })

  test("the summary counts the repo's ships, the follow-ups per 100 and those on plan rows", async () => {
    const model = await read()
    expect(model.summary).toEqual({ ships: 2, followUps: 4, per100Ships: 200, onPlanRows: 2 })
  })

  test('the window reads what happened inside it, but a ship before it still counts as followed', async () => {
    const model = await read(7, 'app')
    // 7 days before 1 December: from 24 November; only issue_5's late note falls in, and no ship is within 14 days of it
    expect(model.entries).toEqual([])
    expect(model.summary).toMatchObject({ ships: 0, followUps: 0, per100Ships: null })
  })

  test("the filing note, the Errand note, the factory's notes and a note on the shipped Issue itself are no follow-up", async () => {
    const model = await read()
    expect(model.entries.map((e) => e.followUp.at)).not.toContain(at(3, 6).toISOString())
    expect(model.entries.map((e) => e.followUp.at)).not.toContain(at(3, 7).toISOString())
    expect(model.entries.filter((e) => e.followUp.issue === 'issue_1')).toEqual([])
  })

  test("a ship no filed row names takes the key of its filer's plan and counts, never a work plan's for the read token", async () => {
    const owner = await read(30, 'rows')
    expect(owner.entries.map((e) => [e.followUp.issue, e.planRow])).toEqual([
      ['issue_13', 'work-app:other-row'],
      ['issue_11', 'own-row'],
    ])
    expect(owner.summary.onPlanRows).toBe(2)
    const redacted = await readMaybe(30, 'rows', true)
    expect(redacted?.entries.map((e) => e.planRow)).toEqual([null, 'own-row'])
    expect(redacted?.summary.onPlanRows).toBe(1)
  })

  test('a project of the factory only: an unknown name is null, a work project is null for the read token', async () => {
    expect(await readMaybe(30, 'nothing')).toBeNull()
    expect(await readMaybe(30, 'work-app', true)).toBeNull()
    const owner = await read(30, 'work-app')
    expect(lines(owner)).toEqual([['issue_8', 'filed', 'issue_9', 48, null]])
  })
})
