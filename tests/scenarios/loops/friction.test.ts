import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileIssue } from '../flow.ts'
import { RETRO_TITLE } from '../../../apps/server/src/domains/improve/retro.ts'
import { type Lab, startLab } from '../planning/lab.ts'
import { establishFinders, runLoop } from './support.ts'

/**
 * The friction loop against the real server and Postgres: the counts are seeded with SQL, and every pass is driven through
 * `factory loop run friction` (the intervals are off). No agw is involved; the signals go through intake's rules.
 *
 * The seeded history has two halves. What was recorded a day ago is before the counting epoch (which sits twelve hours
 * ago); what was recorded an hour ago is after it. Only the second half may count.
 */
let lab: Lab
let seeded = 0
const FRICTION = 'agent:software-factory'
const OLD = '1 day'
const NEW = '1 hour'

beforeAll(async () => {
  const epochFile = join(mkdtempSync(join(tmpdir(), 'friction-epoch-')), 'throughput.json')
  writeFileSync(epochFile, JSON.stringify({ epoch: new Date(Date.now() - 12 * 3_600_000).toISOString() }))
  lab = await startLab({
    leads: true,
    env: { FACTORY_THROUGHPUT_FILE: epochFile },
    repos: {
      app: { project: 'apiVersion: factory/v2\nname: app\nleads: 8\n' },
      'software-factory': { project: 'apiVersion: factory/v2\nname: software-factory\nleads: 2\n' },
    },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
  // The seeds store applied events past an Issue's version (`close`, `leadGone`): facts for the rates, never a log that replays.
  lab.world.checkRows = false
  await establishFinders(lab, 'friction', [
    'regression',
    'refusal',
    'signal_held',
    'touch',
    'lead_gone',
    'ship_refused',
    'kpi',
    'judge',
    'errand',
    'api_refused',
  ])
})

afterAll(() => lab.stop())

const sql = () => lab.world.db.sql

const refuse = async (issue: string, kind: string, detail: string, times: number, ago = NEW) => {
  for (let i = 0; i < times; i++) {
    await sql()`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, detail)
      VALUES (${`event_seed_${++seeded}`}, ${issue}, ${`seed-${seeded}`}, ${kind}, '{}'::jsonb, 'lead',
        now() - ${ago}::interval, 'refused', ${detail})`
  }
}

/** Issues closed: what every rate divides by. The facts only; the Issue itself is not touched. */
const close = async (issue: string, times: number, ago = NEW) => {
  for (let i = 0; i < times; i++) {
    await sql()`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`event_seed_${++seeded}`}, ${issue}, ${`seed-${seeded}`}, 'closed', '{}'::jsonb, 'factory',
        now() - ${ago}::interval, 'applied', ${1000 + seeded}, 'closed')`
  }
}

const leadGone = async (issue: string, times: number) => {
  for (let i = 0; i < times; i++) {
    await sql()`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`event_seed_${++seeded}`}, ${issue}, ${`seed-${seeded}`}, 'lead_gone', '{}'::jsonb, 'factory',
        now() - interval '1 hour', 'applied', ${1000 + seeded}, 'working')`
  }
}

const refuseShips = async (issue: string, detail: string, times: number) => {
  for (let i = 0; i < times; i++) {
    await sql()`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, detail, reported)
      VALUES (${`ship_seed_${++seeded}`}, ${issue}, 1, ${`seed-ship-${seeded}`}, now() - interval '1 hour', 'refused',
        ${detail}, '[]'::jsonb)`
  }
}

const regress = (issue: string, ago = NEW) =>
  sql()`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
    VALUES (${`watch-seed-${++seeded}`}, ${issue}, 1, ${seeded}, now() - interval '2 days', 0, 'regressed', now() - ${ago}::interval)`

const hold = async (source: string, times: number) => {
  for (let i = 0; i < times; i++) {
    await sql()`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state)
      VALUES (${`signal_seed_${++seeded}`}, ${source}, 'feedback', 'feedback', 'outside', 'app', ${`seed-${seeded}`},
        'A held complaint', 'words', now() - interval '1 hour', 'held')`
  }
}

const filedSignals = async () =>
  (await sql()`SELECT title, text, state, issue_id FROM factory.intake_signals WHERE source = ${FRICTION} ORDER BY title`) as {
    title: string
    text: string
    state: string
    issue_id: string | null
  }[]

const frictionIssues = async (): Promise<number> =>
  Number((await sql()`SELECT count(*) AS n FROM factory.issues WHERE repo = 'software-factory'`)[0].n)

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

interface Pass {
  issues: number
  filed: { key: string; count: number; title: string }[]
  over_budget: { key: string; count: number }[]
  failed: { key: string; reason: string }[]
}

const passes = async (): Promise<Pass[]> => {
  const rows: Record<string, unknown>[] = await sql()`SELECT * FROM factory.friction_passes ORDER BY at`
  return rows.map((row) => ({
    issues: row.issues as number,
    filed: json(row.filed) as { key: string; count: number; title: string }[],
    over_budget: json(row.over_budget) as { key: string; count: number }[],
    failed: json(row.failed) as { key: string; reason: string }[],
  }))
}

const backdate = () => sql()`UPDATE factory.friction_passes SET at = at - interval '8 days'`

let issue: string

test('the first pass counts only the new core and files no pattern: what is over its rate is on the retro reading list, with the evidence', async () => {
  issue = await fileIssue(lab, { repo: 'app', title: 'a change that was refused' })
  // history from before the epoch: a day ago. Every pattern here is far over any threshold.
  await close(issue, 30, OLD)
  await refuse(issue, 'noted', 'an old reason', 20, OLD)
  await regress(issue, OLD)
  await regress(issue, OLD)

  // the new core's own: 40 Issues closed, so a rate of 0.05 is two
  await close(issue, 40)
  await refuse(issue, 'noted', 'not allowed here', 5) // 0.125 per Issue closed: over 0.05
  await refuse(issue, 'started', 'too early', 2) // under the count
  await refuse(issue, 'closed', 'a typo', 2) // under the count
  await refuseShips(issue, 'ship refused, review missing: review v4 at the tier `agw review route`…', 8) // retired
  for (let i = 0; i < 3; i++) await regress(issue) // 0.075 per Issue closed: over 0.05
  await hold('feedback', 3) // 0.075 per Issue closed against 0.2

  const ran = await runLoop(lab, 'friction')
  expect(ran.error).toBeNull()
  expect(ran.summary).toContain('filed 0 Errand signal(s)')
  expect(ran.summary).toContain('(reading list: 2)')

  // the one signal of the pass is the retro, and the reading list is in its text
  const signals = await filedSignals()
  expect(signals.map((s) => s.title)).toEqual([RETRO_TITLE])
  const text = signals[0]?.text ?? ''
  expect(text).toContain('Reading list: the friction pass counts and files nothing of its own')
  expect(text).toContain('An event was refused: not allowed here [')
  expect(text).toContain(
    '5 in the window (0.13 per Issue closed), line 3 in the window and 0.05 per Issue closed (judged from 10 closed)',
  )
  expect(text).toContain(`Issues: ${issue}`)
  expect(text).toContain('Watches that ended in a regression [regression]: 3 in the window')
  // nothing of the old core got through, and nothing under its line
  expect(text).not.toContain('an old reason')
  expect(text).not.toContain('too early')
  expect(text).not.toContain('A held complaint')

  const [pass] = await passes()
  expect(pass?.filed).toEqual([])
  expect(pass?.over_budget).toEqual([])
  expect(pass?.failed).toEqual([])
  // the weekly retro is the only Issue
  expect(await frictionIssues()).toBe(1)
  expect(ran.summary).toContain('retro filed (new)')
})

test('a second run in the same day is not due and files nothing', async () => {
  const ran = await runLoop(lab, 'friction')
  expect(ran.summary).toContain('not due (last pass ')
  expect(await filedSignals()).toHaveLength(1)
  expect(await passes()).toHaveLength(1)
})

test('a pass a day later files nothing: no pattern is filed, and the retro waits for its week', async () => {
  await regress(issue)
  await backdate()
  const ran = await runLoop(lab, 'friction')
  expect(ran.error).toBeNull()
  expect(ran.summary).toContain('filed 0 Errand signal(s)')
  expect(await passes()).toHaveLength(2)
  expect(await filedSignals()).toHaveLength(1)
  expect(await frictionIssues()).toBe(1)
  expect(ran.summary).toContain('retro not due (filed ')
})

test('every count over its line is on the reading list: there is no budget of five', async () => {
  for (const source of ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']) await hold(source, 9) // 0.225 against 0.2
  await backdate()
  const ran = await runLoop(lab, 'friction')
  expect(ran.error).toBeNull()
  const last = (await passes()).at(-1)
  if (!last) throw new Error('no pass recorded')
  expect(last.filed).toEqual([])
  expect(last.over_budget).toEqual([])
  expect(ran.summary).toMatch(/\(reading list: [6-9]\)/)
})

test('under the minimum sample no rate is judged; the patterns that need no rate still are', async () => {
  // five Issues closed: the old and the new sample are both gone from the window's rate, only the count of the serious stays
  await sql()`DELETE FROM factory.issue_events WHERE kind = 'closed' AND key LIKE 'seed-%' AND at > now() - interval '12 hours'`
  await close(issue, 5)
  await leadGone(issue, 2) // serious at any rate
  await backdate()
  const ran = await runLoop(lab, 'friction')
  expect(ran.error).toBeNull()
  const last = (await passes()).at(-1)
  if (!last) throw new Error('no pass recorded')
  expect(last.filed).toEqual([])
  expect(last.over_budget).toEqual([])
  expect(ran.summary).toContain('(reading list: 1)')
})

test('a window with nothing over a threshold still records its pass', async () => {
  await sql()`DELETE FROM factory.issue_events WHERE key LIKE 'seed-%'`
  await sql()`DELETE FROM factory.quality_ships WHERE event_key LIKE 'seed-ship-%'`
  await sql()`DELETE FROM factory.quality_watches WHERE key LIKE 'watch-seed-%'`
  await sql()`DELETE FROM factory.intake_signals WHERE id LIKE 'signal_seed_%'`
  await backdate()
  const before = (await passes()).length
  const ran = await runLoop(lab, 'friction')
  expect(ran.error).toBeNull()
  expect(ran.summary).toContain('filed 0 Errand signal(s)')
  expect(ran.summary).toContain('(reading list: 0)')
  const all = await passes()
  expect(all).toHaveLength(before + 1)
  expect(all.at(-1)).toMatchObject({ filed: [], over_budget: [], failed: [] })
})

test('200 Issues closed within an hour make a pass due before the day is out, and 199 do not', async () => {
  await sql()`DELETE FROM factory.issue_events WHERE key LIKE 'seed-%'`
  // the last pass was three hours ago: the day has not passed
  await sql()`UPDATE factory.friction_passes SET at = now() - interval '3 hours'`
  const before = (await passes()).length
  await close(issue, 199, '1 hour')
  const quiet = await runLoop(lab, 'friction')
  expect(quiet.error).toBeNull()
  expect(quiet.summary).toContain('not due (last pass ')
  expect(await passes()).toHaveLength(before)

  await close(issue, 1, '30 minutes')
  const ran = await runLoop(lab, 'friction')
  expect(ran.error).toBeNull()
  expect(ran.summary).toContain('volume pass: filed ')
  const all = await passes()
  expect(all).toHaveLength(before + 1)
  // a pass files no pattern
  expect(all.at(-1)?.filed).toEqual([])
  // the pass restarts the count: the next run is quiet again
  expect((await runLoop(lab, 'friction')).summary).toContain('not due (last pass ')
})
