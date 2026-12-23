import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { laterPlansOf } from '../../src/app/plan-later.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { setPlanStatus } from '../../src/app/planning-slate.ts'
import { laterPlans, openBuildsOf } from '../../src/kernel/plan-later.ts'
import { ok } from '../../src/kernel/result.ts'
import { readLater } from '../../src/read/plan-later.ts'
import { startWorld, value, type World } from './support.ts'

const AT = new Date('2026-11-07T12:00:00Z')

describe('the rule', () => {
  /** The later plans among `blocks` (null: no block). */
  const later = (
    blocks: Record<string, unknown>,
    { closed = [], builds = {} }: { closed?: string[]; builds?: Record<string, number> } = {},
  ) =>
    [
      ...laterPlans({
        plans: Object.entries(blocks).map(([id, block]) => ({ id, later: block, syncedAt: AT })),
        closed: new Set(closed),
        openBuilds: new Map(Object.entries(builds)),
      }).keys(),
    ].sort()

  test('a block makes a plan later until it leaves; a closed plan stays closed', () => {
    expect(later({ 'app/a': {}, 'app/b': null, 'app/c': { when: 'the gate passes' } })).toEqual(['app/a', 'app/c'])
    expect(later({ 'app/a': {} }, { closed: ['app/a'] })).toEqual([])
    // a window starts nothing
    expect(later({ 'app/a': { window: { from: '2020-01' } } })).toEqual(['app/a'])
  })

  test('`after` releases a plan once each named plan is stored, not later and closed or built', () => {
    const waits = { 'app/next': { after: ['app/one', 'app/two'] }, 'app/one': null, 'app/two': null }
    expect(later(waits, { builds: { 'app/one': 1 } })).toEqual(['app/next'])
    expect(later(waits, { builds: { 'app/one': 1 }, closed: ['app/one'] })).toEqual([])
    expect(later(waits)).toEqual([])
    expect(later({ ...waits, 'app/two': {} })).toEqual(['app/next', 'app/two'])
    expect(later({ 'app/next': { after: ['app/gone'] } })).toEqual(['app/next'])
  })

  test('a chain opens link by link, and plans that wait for each other stay later', () => {
    const chain = { 'app/c': { after: ['app/b'] }, 'app/b': { after: ['app/a'] }, 'app/a': null }
    expect(later(chain)).toEqual([])
    expect(later(chain, { builds: { 'app/b': 2 } })).toEqual(['app/c'])
    expect(later({ 'app/a': { after: ['app/b'] }, 'app/b': { after: ['app/a'] } })).toEqual(['app/a', 'app/b'])
  })

  test('a block that does not parse keeps its plan later', () => {
    expect(later({ 'app/a': { after: 'app/b' }, 'app/b': null })).toEqual(['app/a'])
  })

  test('an open build is an open file that parses, is no read row and whose Issue has not closed', () => {
    const row = { project: 'app', plan: 'one', open: true, head: {}, parseError: null }
    const rows = [
      { ...row, key: 'build' },
      { ...row, key: 'shipped' },
      { ...row, key: 'done', open: false },
      { ...row, key: 'broken', head: null, parseError: 'no title' },
      { ...row, key: 'figure', head: { measures: 'leads an hour' } },
      { ...row, key: 'read', head: { template: 'read@1a2b3c4' } },
    ]
    expect([...openBuildsOf(rows, new Set(['app:shipped']))]).toEqual([['app/one', 1]])
  })
})

describe('the facts as stored', () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  beforeEach(async () => {
    await world.reset()
  })

  /** The later plans as the use cases and as the reads see them, which must agree. */
  const both = async () => {
    const app = value(await world.deps.uow.run(async (stores) => ok(await laterPlansOf(stores))))
    const read = await readLater(world.db.sql)
    expect([...read].sort()).toEqual([...app].sort())
    return [...app.keys()].sort()
  }

  test('the use cases and the reads agree on the later plans, before and after a release', async () => {
    expect(await both()).toEqual([])
    const files = {
      'one/plan.md': '---\nproduct: app\ntitle: one\n---\n',
      'one/a.yaml': 'title: A\nfacts: { why: a }\n',
      'next/plan.md': '---\nproduct: app\ntitle: next\nlater: { after: [app/one] }\n---\n',
      'next/b.yaml': 'title: B\nfacts: { why: b }\n',
      'some-day/plan.md': '---\nproduct: app\ntitle: some day\nlater: {}\n---\n',
      'over/plan.md': '---\nproduct: app\ntitle: over\nlater: {}\n---\n',
    }
    world.source.add('app', {
      project: { state: 'text', sha: 'sha', value: { apiVersion: 'factory/v2', name: 'app' } },
      folder: {
        commit: 'c1',
        files: Object.entries(files).map(([path, text]) => ({
          path: `docs/plan/${path}`,
          blob: new Bun.CryptoHasher('sha1').update(text).digest('hex'),
          state: 'text' as const,
          text,
        })),
      },
    })
    const [filed] = value(await planningPass(world.deps)).filed
    if (filed?.row !== 'a') throw new Error(`filed ${filed?.row}, not a`)
    value(await setPlanStatus(world.deps, { plan: 'app/over', verb: 'close', reason: 'r', actor: 'owner' }))
    expect(await both()).toEqual(['app/next', 'app/some-day'])

    await world.send(filed.issue, 'cancelled', 'cancelled', { reason: 'built elsewhere' }, 'owner')
    expect(await both()).toEqual(['app/some-day'])
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['b'])
    expect((await postgresPlanningStore(world.db.sql).planRows('app', 'next')).map((row) => row.key)).toEqual(['b'])
  })
})
