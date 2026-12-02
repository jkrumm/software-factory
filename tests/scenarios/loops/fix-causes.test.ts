import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Lab, startLab } from '../planning/lab.ts'
import { runLoop } from './support.ts'

/**
 * The fix-causes loop against the real server and Postgres, the real git reader and a fixture repo with conventional
 * commits dated now and ten days ago. No agw is called; every pass is driven through `factory loop run fix-causes` (the
 * intervals are off).
 */
let lab: Lab

const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY)
let n = 0
const commit = (message: string, days: number) =>
  lab.commit('f1', { [`file-${++n}.txt`]: message }, { message, date: ago(days) })

beforeAll(async () => {
  lab = await startLab({
    leads: true,
    repos: { f1: { project: 'apiVersion: factory/v2\nname: f1\nleads: 2\n' }, work: {} },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
  // oldest first: git stops walking at a commit older than the window
  await commit('fix!: outside the window', 100)
  await commit('fix(docs): a stale link', 10)
  await commit('fix: wrong total with two coupons', 10)
  await commit('feat: a new thing', 0)
  await commit('fix(test): flaky timer in the suite', 0)
  await commit('fix(ci): pin the runner', 0)
  await commit('fix(queue): race on the claim', 0)
  await commit('docs: fix a typo', 0)
})

afterAll(async () => {
  await lab.stop()
})

const stored = async (): Promise<Record<string, string | null>> => {
  const rows = (await lab.world.db.sql`SELECT subject, scope FROM factory.fix_commits WHERE repo = 'f1'`) as {
    subject: string
    scope: string | null
  }[]
  return Object.fromEntries(rows.map((r) => [r.subject, r.scope]))
}

test('a pass stores the fix commits of the window with their scope, and a later pass nothing new', async () => {
  const first = await runLoop(lab, 'fix-causes')
  expect(first).toMatchObject({ started: true, error: null })
  const expected = {
    'fix(test): flaky timer in the suite': 'test',
    'fix(docs): a stale link': 'docs',
    'fix(ci): pin the runner': 'ci',
    'fix(queue): race on the claim': 'queue',
    'fix: wrong total with two coupons': null,
  }
  expect(await stored()).toEqual(expected)

  expect((await runLoop(lab, 'fix-causes')).error).toBeNull()
  expect(await stored()).toEqual(expected)
})

test('a commit made after a pass is stored by the next one', async () => {
  await commit('fix(api): the schema and the client disagree', 1)
  await runLoop(lab, 'fix-causes')
  expect((await stored())['fix(api): the schema and the client disagree']).toBe('api')
  expect(Object.keys(await stored())).toHaveLength(6)
})

test('factory read loop-yield is retired and points to finders', async () => {
  const result = await lab.cli(['read', 'loop-yield'])
  expect(result.code).toBe(2)
  expect(result.err).toContain('factory read finders')
})

test('factory read fix-commits is retired and points to fix-follow', async () => {
  const result = await lab.cli(['read', 'fix-commits'])
  expect(result.code).toBe(2)
  expect(result.err).toContain('factory read fix-follow')
})
