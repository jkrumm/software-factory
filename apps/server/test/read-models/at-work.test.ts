import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { AtWork, AT_WORK_STATIONS, NowModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { join } from 'node:path'
import type { SQL } from 'bun'
import type { MergeStandings } from '../../src/domains/improve/ports.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { readAtWork } from '../../src/read/at-work.ts'
import { nowReader } from '../../src/read/now.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const productsFile = join(import.meta.dir, 'no-products.json')

type Standing = { askedAt: Date | null; heldSince: Date | null; deployingSince: Date | null }
const NONE: Standing = { askedAt: null, heldSince: null, deployingSince: null }
const line = (of: Record<number, Partial<Standing>> = {}): MergeStandings => ({
  standings: (worktrees) =>
    Promise.resolve(
      ok(new Map(worktrees.map((w) => [w, { ...NONE, ...of[Number(/factory-([0-9]+)-/.exec(w)?.[1])] }]))),
    ),
})

let n = 0
const next = () => ++n
async function change(number: number, state: string, options: { repo?: string; wait?: string; since?: number } = {}) {
  const { repo = 'app', wait, since = 120 } = options
  const id = `issue_${number}`
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version, plan)
    VALUES (${id}, ${repo}, ${state}, ${wait ?? null}, 2, 'app/demo')`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`ev_${number}_1`}, ${id}, ${`k_${number}_1`}, 'filed',
      ${JSON.stringify({ title: `Title ${number}`, origin: 'you' })}::text::jsonb, 'owner', ${ago(since + 10)}, 'applied', 1, NULL, 'queued'),
      (${`ev_${number}_2`}, ${id}, ${`k_${number}_2`}, 'seeded', '{}'::jsonb, 'factory', ${ago(since)}, 'applied', 2, 'queued', ${state})`
  await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at, started_at)
    VALUES (${id}, 1, ${`factory/${number}-1`}, ${`/w/.claude/worktrees/factory-${number}-1`}, ${ago(since)}, ${ago(since)})`
}

async function hook(number: number, kind: string, minutes: number, session = `lead-${number}`) {
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES (${`hk_${next()}`}, ${session}, ${`issue_${number}`}, 1, ${kind}, ${ago(minutes)}, ${ago(minutes)})`
}

async function slot(number: number, granted: boolean, minutes: number) {
  await sql`INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, cwd)
    VALUES (${`slot_${number}`}, 'app check-fast', ${ago(minutes)}, ${NOW}, ${granted ? number : null},
      ${granted ? ago(-5) : null}, ${granted ? ago(minutes) : null}, ${`/w/.claude/worktrees/factory-${number}-1`})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('app', '/src/app', '{}'::jsonb, 'file', ${NOW})`
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('secret', '/src/secret', '{"work":true}'::jsonb, 'file', ${NOW})`
  // ten finished turns of 1..10 minutes, beside the two of 20 the changes below have finished: usual 6.5
  for (let i = 1; i <= 10; i++) {
    await hook(900, 'turn_started', 1000 + i * 30, `old-${i}`)
    await hook(900, 'turn_ended', 1000 + i * 30 - i, `old-${i}`)
  }
  await change(1, 'working')
  await hook(1, 'turn_started', 60)
  await change(2, 'working')
  await hook(2, 'turn_started', 4)
  await change(3, 'working')
  await hook(3, 'turn_started', 30)
  await slot(3, true, 2)
  await change(4, 'working')
  await slot(4, false, 3)
  await change(5, 'working')
  await hook(5, 'turn_started', 40)
  await change(6, 'working')
  await hook(6, 'turn_started', 40)
  await change(7, 'working')
  await hook(7, 'turn_started', 40)
  await hook(7, 'turn_ended', 20)
  await change(8, 'working')
  await hook(8, 'turn_started', 40)
  await change(9, 'working')
  await change(10, 'working')
  await hook(10, 'turn_started', 40)
  await hook(10, 'api_error', 20)
  await change(11, 'working', { repo: 'secret' })
  await change(12, 'watching', { since: 15 })
  await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms)
    VALUES ('w', 'issue_12', 1, 1, ${ago(15)}, ${60 * 60_000})`
  await change(13, 'waiting', { wait: 'decision', since: 25 })
})
afterAll(() => db.stop())

const read = async (mergeLine: MergeStandings | undefined) =>
  AtWork.parse(await readAtWork(sql, { now: NOW, productsFile, mergeLine, lineTimeoutMs: 100 }))
const jam = line({
  5: { askedAt: ago(8) },
  6: { askedAt: ago(8), heldSince: ago(6) },
  8: { deployingSince: ago(2) },
})

describe('at work', () => {
  test('puts every change at its station, since when', async () => {
    const { agents } = await read(jam)
    const found = new Map(agents.map((a) => [a.issue, [a.station, a.since]]))
    const at = (station: string, minutes: number | null) => [
      station,
      minutes === null ? null : ago(minutes).toISOString(),
    ]
    expect(Object.fromEntries(found)).toEqual({
      issue_1: at('building', 60),
      issue_2: at('building', 4),
      issue_3: at('checking', 2),
      issue_4: at('checking', 3),
      issue_5: at('landing', 8),
      issue_6: at('landing', 6),
      issue_7: at('landing', 20),
      issue_8: at('going_live', 2),
      issue_9: at('unknown', null),
      issue_10: at('unknown', 20),
      issue_11: at('unknown', null),
    })
  })

  test('marks one stuck past nine of ten finished ones, and none where under ten finished', async () => {
    const { agents } = await read(jam)
    const of = (id: string) => agents.find((a) => a.issue === id)
    expect(of('issue_1')).toMatchObject({ usualMinutes: 6.5, stuck: true })
    expect(of('issue_2')).toMatchObject({ usualMinutes: 6.5, stuck: false })
    expect(of('issue_6')).toMatchObject({ usualMinutes: null, stuck: false })
  })

  test('keeps watches and waits apart, with their end and reason', async () => {
    const model = await read(jam)
    expect(model.proving).toMatchObject([
      { issue: 'issue_12', since: ago(15).toISOString(), until: ago(-45).toISOString() },
    ])
    expect(model.aside).toMatchObject([{ issue: 'issue_13', reason: 'decision', since: ago(25).toISOString() }])
  })

  test('gives a work repo no words', async () => {
    const work = (await read(jam)).agents.find((a) => a.issue === 'issue_11')
    expect(work?.agent).toBe('lead-11-1')
    expect(work).toMatchObject({ product: null, plan: null })
    expect(work?.title).not.toContain('11')
    expect((await read(jam)).agents.find((a) => a.issue === 'issue_1')).toMatchObject({
      title: 'Title 1',
      product: 'app',
      plan: 'app/demo',
    })
  })

  test('says so when the line does not answer, and still places every change', async () => {
    const silent: MergeStandings[] = [
      { standings: () => new Promise(() => {}) },
      { standings: () => Promise.resolve(err(portError('timeout', 'ps did not answer in time'))) },
    ]
    for (const mergeLine of silent) {
      const { agents } = await read(mergeLine)
      expect(agents).toHaveLength(11)
      expect(agents.find((a) => a.issue === 'issue_5')).toMatchObject({ station: 'building' })
      expect(agents.find((a) => a.issue === 'issue_7')?.on).toContain('did not answer')
    }
  })

  test('its stations add up to at work of the now read', async () => {
    const { agents } = await read(jam)
    const model = NowModel.parse(await nowReader({ sql, productsFile })({ now: NOW, window: '24h' }))
    const perStation = AT_WORK_STATIONS.map((station) => agents.filter((a) => a.station === station).length)
    expect(perStation.reduce((a, b) => a + b, 0)).toBe(model.counts.atWork ?? -1)
  })
})
