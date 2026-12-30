import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { everyFiledRow } from '../../src/adapters/postgres/filed-rows.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { readChain } from '../../src/read/chain.ts'
import { readLater } from '../../src/read/plan-later.ts'
import { startWorld, value, type World } from './support.ts'

const AT = new Date('2026-11-07T12:00:00Z')

describe('the filed rows', () => {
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

  const store = () => postgresPlanningStore(world.db.sql)

  test('the table is read once, and again after a row is recorded or moved', async () => {
    const first = await world.queued({ repo: 'app' })
    const second = await world.queued({ repo: 'app' })
    await store().recordFiledRow({ project: 'app', key: 'a', issue: first, at: AT })
    const read = await everyFiledRow(world.db.sql)
    expect(await everyFiledRow(world.db.sql)).toBe(read)
    expect([...read.keys()]).toEqual(['app:a'])

    await store().recordFiledRow({ project: 'app', key: 'b', issue: second, at: AT })
    expect([...(await everyFiledRow(world.db.sql)).keys()].sort()).toEqual(['app:a', 'app:b'])

    const third = await world.queued({ repo: 'app' })
    await store().moveFiledRow({ from: second, to: third, at: AT })
    expect((await store().filedRows()).get('app:b')).toBe(third)
  })

  test('a caller that changes its map leaves the next answer whole', async () => {
    const issue = await world.queued({ repo: 'app' })
    await store().recordFiledRow({ project: 'app', key: 'a', issue, at: AT })
    ;(await store().filedRows()).clear()
    expect((await store().filedRows()).get('app:a')).toBe(issue)
  })

  /** Two plan folders: `one` holds row a, and `next` is later until `one` is built. */
  const folder = (title: string, why: string) => {
    const files = {
      'one/plan.md': '---\nproduct: app\ntitle: one\n---\n',
      'one/a.yaml': `title: ${title}\nfacts: { why: ${why} }\n`,
      'next/plan.md': '---\nproduct: app\ntitle: next\nlater: { after: [app/one] }\n---\n',
      'next/b.yaml': 'title: B\nfacts: { why: b }\n',
    }
    return {
      commit: why,
      files: Object.entries(files).map(([path, text]) => ({
        path: `docs/plan/${path}`,
        blob: new Bun.CryptoHasher('sha1').update(text).digest('hex'),
        state: 'text' as const,
        text,
      })),
    }
  }

  /** The Issue the planning pass files for row a. */
  const filedFromFolder = async () => {
    world.source.add('app', {
      project: { state: 'text', sha: 'sha', value: { apiVersion: 'factory/v2', name: 'app' } },
      folder: folder('A', 'a'),
    })
    const [filed] = value(await planningPass(world.deps)).filed
    if (filed?.row !== 'a') throw new Error(`filed ${filed?.row}, not a`)
    return filed.issue
  }

  test('a chain that drops a reused key leaves the next answer whole', async () => {
    const issue = await filedFromFolder()
    await world.send(issue, 'cancelled', 'cancelled', { reason: 'r' }, 'owner')
    world.source.set('app', { folder: folder('Another change', 'else') })
    value(await syncProjects(world.deps, { fetch: false }))
    const chain = await readChain(world.db.sql, AT)
    expect(chain.nodes.map((node) => node.id)).toContain('row:app:a')
    expect((await everyFiledRow(world.db.sql)).has('app:a')).toBe(true)
  })

  test('readLater sees an Issue close and reopen at its next call', async () => {
    const issue = await filedFromFolder()
    const later = async () => [...(await readLater(world.db.sql)).keys()]
    expect(await later()).toEqual(['app/next'])
    await world.send(issue, 'cancelled', 'cancelled', { reason: 'r' }, 'owner')
    expect(await later()).toEqual([])
    await world.send(issue, 'reopened', 'reopened', { reason: 'r' }, 'owner')
    expect(await later()).toEqual(['app/next'])
  })
})
