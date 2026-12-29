import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { FixFollowModel, InsightsModel, KpiModel } from '@software-factory/contract'
import type { LeadsWorld } from '../leads/support.ts'
import { commit, scriptReview, ship, startQualityWorld, workingIssue } from './support.ts'

/**
 * Fix-follow end to end: three Issues ship through the gate (which records each landed range), the fix-causes loop reads
 * the ranges and blames the fixes with real git, and `read fix-follow` and `read kpis` count.
 */
setDefaultTimeout(120_000)

let lw: LeadsWorld

const lines = (...values: string[]) => values.map((value, i) => `export const v${i} = ${value}\n`).join('')

const shipped = async (title: string, ...commits: (() => Promise<string>)[]): Promise<void> => {
  const id = await workingIssue(lw, title)
  const shas: string[] = []
  for (const make of commits) shas.push(await make())
  expect((await ship(lw.world, lw.server, id, { call: 'ship-1', commits: shas })).code).toBe(0)
}

const read = async (): Promise<FixFollowModel> => {
  const result = await lw.cli(['read', 'fix-follow', '--format', 'json'])
  expect(result.code).toBe(0)
  return FixFollowModel.parse(JSON.parse(result.out))
}

beforeAll(async () => {
  lw = await startQualityWorld()
  await scriptReview(lw.world, 'covered')
  await shipped('first', () => commit(lw, 'src/a.ts', lines('1', '2', '3', '4', '5'), 'feat: a'))
  // another Issue's fix changes three of the first one's lines
  await shipped('second', () => commit(lw, 'src/a.ts', lines('10', '20', '30', '4', '5'), 'fix: a counts wrong'))
  // an Issue that fixes its own lines is not followed
  await shipped(
    'third',
    () => commit(lw, 'src/c.ts', lines('1', '2', '3'), 'feat: c'),
    () => commit(lw, 'src/c.ts', lines('4', '5', '6'), 'fix: c counts wrong'),
  )
  expect((await lw.cli(['loop', 'run', 'fix-causes'])).code).toBe(0)
})

afterAll(async () => {
  await lw.stop()
})

test('a ship younger than 72 hours is counted and in no share', async () => {
  const model = await read()
  expect(model.repos).toMatchObject([
    { key: 'example', ships: 3, noRange: 0, unread: 0, due72h: 0, followed72h: 0, share72h: null },
  ])
})

test('the second Issue’s fix of three lines of the first is one follow; a fix by the same Issue is none', async () => {
  const sql = lw.world.db.sql
  await sql`UPDATE factory.landed_commits SET landed_at = landed_at - interval '4 days'`
  await sql`UPDATE factory.fix_scans SET committed_at = committed_at - interval '4 days'`
  const links = await sql`SELECT lines, share FROM factory.fix_links ORDER BY lines, fix_sha`
  expect([...links]).toEqual([
    { lines: 3, share: 1 },
    { lines: 3, share: 1 },
  ])

  const model = await read()
  const counted = { ships: 3, due72h: 3, followed72h: 1, share72h: 1 / 3, due7d: 0, followed7d: 0, share7d: null }
  expect(model.total).toMatchObject(counted)
  expect(model.repos).toMatchObject([{ key: 'example', ...counted }])
  expect(model.byFiles.map((group) => [group.key, group.ships, group.followed72h])).toEqual([
    ['1-2', 3, 1],
    ['3-9', 0, 0],
    ['10+', 0, 0],
  ])
  expect(model.bySeat.reduce((sum, group) => sum + group.ships, 0)).toBe(3)
  expect(model.products).toMatchObject([{ key: 'example', ...counted }])
  expect(model.pairs).toMatchObject([{ product: 'example', title: 'First', fixTitle: 'Second' }])

  // a done-twice insight lists the changes it counts
  await sql`INSERT INTO factory.insights (rule, product, figure, body, found_at, last_true_at)
    VALUES ('redone', 'example', 0.5, ${JSON.stringify({
      claim: 'c',
      unit: 'share',
      window: '30 days',
      counted: 'c',
      couldBeWrong: 'w',
      act: 'a',
      nextReading: '2030-01-01',
      done: null,
    })}::text::jsonb, now(), now())`
  const insights = await lw.cli(['read', 'insights', '--format', 'json'])
  expect(insights.code).toBe(0)
  expect(InsightsModel.parse(JSON.parse(insights.out)).insights).toMatchObject([{ pairs: [{ title: 'First' }] }])
  // listed as of the pass that counted: a change that became due later is not among them
  await sql`UPDATE factory.insights SET last_true_at = now() - interval '40 days'`
  const earlier = await lw.cli(['read', 'insights', '--format', 'json'])
  expect(InsightsModel.parse(JSON.parse(earlier.out)).insights).toMatchObject([{ pairs: [] }])

  const kpis = await lw.cli(['read', 'kpis', '--format', 'json'])
  expect(kpis.code).toBe(0)
  const kpi = KpiModel.parse(JSON.parse(kpis.out)).kpis.find((k) => k.key === 'fix_follow_72h')
  expect(kpi).toMatchObject({ value: 1 / 3, n: 3, count: 1, parts: [{ key: 'repo:example', count: 1, n: 3 }] })
})

test('a repo no open project covers is not named: its ships are in no figure', async () => {
  const sql = lw.world.db.sql
  await sql`UPDATE factory.planning_projects SET project = project || '{"work": true}'::jsonb WHERE name = 'example'`
  const model = await read()
  expect(model.repos).toEqual([])
  expect([model.products, model.pairs]).toEqual([[], []])
  expect(model.total).toMatchObject({ ships: 0, noRange: 0, unread: 0 })
  await sql`UPDATE factory.planning_projects SET project = project - 'work' WHERE name = 'example'`
})

test('a ship whose evidence holds no range is counted apart', async () => {
  await lw.world.db.sql`
    UPDATE factory.quality_evidence SET payload = payload - 'landedRange'
    WHERE id = (SELECT id FROM factory.quality_evidence WHERE kind = 'commits' ORDER BY at DESC LIMIT 1)`
  expect((await read()).total).toMatchObject({ ships: 2, noRange: 1, followed72h: 1 })
})
