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

type Standing = { askedAt: Date | null; heldSince: Date | null; deployingSince: Date | null; ciSince: Date | null }
const NONE: Standing = { askedAt: null, heldSince: null, deployingSince: null, ciSince: null }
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

/** The story of a change's lead, as the factory keeps it for one whose live file it reads. */
async function heardHere(number: number) {
  await sql`INSERT INTO factory.session_story_cursors (session, file, read_to, state)
    VALUES (${`lead-${number}-1`}, 'f', 0, '{}'::jsonb)`
}

async function slot(number: number, granted: boolean, minutes: number) {
  await sql`INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, cwd)
    VALUES (${`slot_${number}`}, 'app check-fast', ${ago(minutes)}, ${NOW}, ${granted ? number : null},
      ${granted ? ago(-5) : null}, ${granted ? ago(minutes) : null}, ${`/w/.claude/worktrees/factory-${number}-1`})`
}

/** A finished change of the product, closed a day ago: the seconds of each of its visits to a station. */
async function finished(number: number, visits: Record<string, number[]>) {
  await sql`INSERT INTO factory.way_time (issue_id, project, closed_at, seconds, lost, visits)
    VALUES (${`issue_${number}`}, 'app', ${ago(1440)}, '{}'::text::jsonb, '{}'::text::jsonb,
      ${JSON.stringify(visits)}::text::jsonb)`
}

/** A finished CI run of a change's branch in `repo`, queued `from` minutes ago and finished `to` minutes ago. */
async function ci(number: number, repo: string, from: number, to: number) {
  await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, queued_at, started_at, finished_at, conclusion)
    VALUES (${repo}, ${from}, 'check', 'push', ${`factory/${number}-1`}, 'abc123', ${ago(from)}, ${ago(from)}, ${ago(to)}, 'success')`
}

/** A one-minute test-slot step of change `number`, ended `minutes` ago. */
async function step(number: number, minutes: number) {
  await sql`INSERT INTO factory.step_costs (at, name, duration_ms, wait_ms, exit_code, cwd)
    VALUES (${ago(minutes)}, ${`factory-${number}-1 check-fast`}, 60000, 0, 0, ${`/w/.claude/worktrees/factory-${number}-1`})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('app', '/src/app', '{}'::jsonb, 'file', ${NOW})`
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('secret', '/src/secret', '{"work":true}'::jsonb, 'file', ${NOW})`
  // ten finished changes whose longest stay building was 1 to 10 minutes: usual 5.5, the short stays between counting nothing
  for (let i = 1; i <= 10; i++) await finished(900 + i, { building: [5, 5, i * 60, 5] })
  // and ten visits to Checking of one minute: its usual is a minute, so the ten-minute floor is what holds
  for (let i = 1; i <= 10; i++) await finished(950 + i, { checking: [60] })
  await change(1, 'working')
  await hook(1, 'turn_started', 60)
  // its lines are read, as of a lead on this machine
  await heardHere(1)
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
  // five one-minute checks, and the last slot of Checking still running: five minutes there, not stuck
  await change(14, 'working')
  for (const minutes of [50, 40, 30, 20, 10]) await step(14, minutes)
  await slot(14, true, 0)
  // a turn that ended 45 minutes ago: the change waits at landing for its CI run, which counts there
  await change(15, 'working')
  await hook(15, 'turn_started', 60)
  await hook(15, 'turn_ended', 45)
  // a change in merge: its own CI run of ten minutes, and a run of another repo on its branch that is not its
  await change(16, 'working')
  await ci(16, 'app', 30, 20)
  await ci(16, 'secret', 60, 55)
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
      issue_6: at('landing', 8),
      issue_7: at('landing', 20),
      issue_8: at('going_live', 2),
      issue_9: at('unknown', null),
      issue_10: at('unknown', 20),
      issue_11: at('unknown', null),
      issue_14: at('checking', 51),
      issue_15: at('landing', 45),
      issue_16: at('unknown', null),
    })
  })

  test('a lead inside a land that waits for CI is landing, and says so', async () => {
    const { agents } = await read(line({ 1: { ciSince: ago(12) } }))
    expect(agents.find((a) => a.issue === 'issue_1')).toMatchObject({
      station: 'landing',
      since: ago(12).toISOString(),
      say: { words: 'Waiting for CI' },
    })
  })

  test('marks one stuck past nine of ten finished ones, and none where under ten finished', async () => {
    const { agents } = await read(jam)
    const of = (id: string) => agents.find((a) => a.issue === id)
    expect(of('issue_1')).toMatchObject({ usualMinutes: 5.5, hereMinutes: 60, stuck: true })
    expect(of('issue_2')).toMatchObject({ usualMinutes: 5.5, hereMinutes: 4, stuck: false })
    expect(of('issue_6')).toMatchObject({ usualMinutes: null, stuck: false })
  })

  test('a change is stuck only once its agent is silent as long as it takes to be long there', async () => {
    const of = async (heard: Date | null) =>
      AtWork.parse(
        await readAtWork(sql, {
          now: NOW,
          productsFile,
          mergeLine: jam,
          lineTimeoutMs: 100,
          heard: () => heard,
        }),
      ).agents.find((a) => a.issue === 'issue_1')
    expect(await of(ago(1))).toMatchObject({ station: 'building', long: true, stuck: false, stayMinutes: 9.1 })
    expect(await of(ago(30))).toMatchObject({ long: true, stuck: true, heardAt: ago(30).toISOString() })
  })

  test('a change whose lead nobody here reads mid-turn is long there, never stuck', async () => {
    const of = async () => (await read(jam)).agents.find((a) => a.issue === 'issue_1')
    await sql`DELETE FROM factory.session_story_cursors WHERE session = 'lead-1-1'`
    expect(await of()).toMatchObject({ long: true, stuck: false })
    await heardHere(1)
    expect(await of()).toMatchObject({ stuck: true })
  })

  test('a lead on another machine is stuck by the last line of its transcript copy, not while it writes', async () => {
    const of = async (lineAt: number, copiedAt: number, callOpen = false) =>
      AtWork.parse(
        await readAtWork(sql, {
          now: NOW,
          productsFile,
          mergeLine: jam,
          lineTimeoutMs: 100,
          remoteLine: () => ({ at: ago(lineAt), copiedAt: ago(copiedAt), callOpen }),
        }),
      ).agents.find((a) => a.issue === 'issue_1')
    await sql`DELETE FROM factory.session_story_cursors WHERE session = 'lead-1-1'`
    expect(await of(40, 1)).toMatchObject({ long: true, stuck: true, heardAt: ago(40).toISOString() })
    expect(await of(2, 1)).toMatchObject({ long: true, stuck: false })
    // a command still runs
    expect(await of(40, 1, true)).toMatchObject({ stuck: false })
    // an old copy says nothing of the time after it
    expect(await of(40, 38)).toMatchObject({ stuck: false })
    await heardHere(1)
  })

  test('a change whose agent left a command running is long there, never stuck', async () => {
    // a turn that ended by itself stands at landing
    for (let i = 1; i <= 10; i++) await finished(970 + i, { landing: [60] })
    const of = async (background: boolean) => {
      await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
        VALUES ('hk_bg', 'lead-1', 'issue_1', 1, 'turn_ended', ${ago(50)}, ${ago(50)},
          ${JSON.stringify({ backgroundTasks: background })}::text::jsonb)`
      const { agents } = await read(jam)
      await sql`DELETE FROM factory.lead_hook_events WHERE key = 'hk_bg'`
      return agents.find((a) => a.issue === 'issue_1')
    }
    expect(await of(true)).toMatchObject({ station: 'landing', long: true, stuck: false })
    expect(await of(false)).toMatchObject({ station: 'landing', long: true, stuck: true })
    await sql`DELETE FROM factory.way_time WHERE issue_id LIKE 'issue_97%' OR issue_id = 'issue_980'`
  })

  test('five one-minute checks with nothing between are one visit, and one still running is never stuck', async () => {
    const { agents } = await read(jam)
    expect(agents.find((a) => a.issue === 'issue_14')).toMatchObject({
      station: 'checking',
      hereMinutes: 51,
      workedMinutes: 5,
      waitedMinutes: 46,
      stuck: false,
    })
  })

  test('a change waiting on its CI run at landing counts the time since its turn ended there', async () => {
    const { agents } = await read(jam)
    expect(agents.find((a) => a.issue === 'issue_15')).toMatchObject({ station: 'landing', hereMinutes: 45 })
  })

  test('a change in merge counts its own CI run there, and not a run of another repo on its branch', async () => {
    const { agents } = await read(line({ 16: { askedAt: ago(8) } }))
    expect(agents.find((a) => a.issue === 'issue_16')).toMatchObject({
      station: 'landing',
      hereMinutes: 30,
      workedMinutes: 10,
      waitedMinutes: 20,
    })
  })

  test('says what each agent does: its sentence of this turn, else its open step, else the station', async () => {
    const said = (number: number, minutes: number, text: string) =>
      sql`INSERT INTO factory.session_story (session, issue_id, key, kind, from_at, to_at, text)
        VALUES (${`lead-${number}-1`}, ${`issue_${number}`}, ${`said:${number}`}, 'sentence', ${ago(minutes)}, ${ago(minutes)}, ${text})`
    await said(1, 5, '**Reading** `story.ts` now. Then the tests.')
    await said(2, 30, 'A sentence of the turn before this one.')
    await said(11, 1, 'Words of a work repository.')
    await sql`INSERT INTO factory.session_story_cursors (session, file, read_to, state)
      VALUES ('lead-6-1', 'f', 0, '{}'::text::jsonb)`
    const opened: unknown[] = []
    const openStep = (state: unknown) => {
      opened.push(state)
      return { work: 'changing' as const, name: 'src/app.ts', since: ago(3), to: ago(1) }
    }
    const stepped = AtWork.parse(await readAtWork(sql, { now: NOW, productsFile, mergeLine: line(), openStep }))
    expect(stepped.agents.find((a) => a.issue === 'issue_6')?.say).toEqual({
      words: 'Changing app.ts',
      at: ago(3).toISOString(),
    })
    // asked of the two agents with a stored story, and of no other
    expect(opened).toHaveLength(2)
    const { agents } = await read(jam)
    const of = (id: string) => agents.find((a) => a.issue === id)?.say
    expect(of('issue_1')).toEqual({ words: 'Reading story.ts now.', at: ago(5).toISOString() })
    expect(of('issue_2')).toEqual({ words: 'Building', at: ago(4).toISOString() })
    expect(of('issue_3')).toEqual({ words: 'Running check-fast', at: ago(2).toISOString() })
    expect(of('issue_4')?.words).toBe('Waiting for a test slot: check-fast')
    expect(of('issue_8')?.words).toBe('Going live')
    expect(of('issue_11')?.words).toBe('Between steps')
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
      expect(agents).toHaveLength(14)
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
