import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { BottleneckModel } from '@software-factory/contract'
import { bottleneck } from '../../src/app/bottleneck.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { setLending, setPlaces } from '../../src/app/queue-places.ts'
import { readProductRows } from '../../src/read/product-rows.ts'
import { startWorld, value, type World } from '../planning/support.ts'

/** The room behind the limit over the real stores: each form, a past hour, an unknown one, and the lending answer. */
const NOW = new Date('2026-12-25T10:30:00.000Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(NOW)
  world.source.add('app', {
    project: { state: 'text' as const, sha: 'sha-app', value: { apiVersion: 'factory/v2', name: 'app', leads: 2 } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
})

async function stretch(kind: string, project: string | null = null): Promise<void> {
  await world.db.sql`
    INSERT INTO factory.limit_now (kind, project, since, figures, seen_at)
    VALUES (${kind}, ${project}, ${ago(30)}, ${{ proof: [], places: null, second: null }}, ${ago(1)})`
}

const read = async (hour: Date | null = null) => {
  const rows = await readProductRows(world.db.sql, '/nowhere')
  return BottleneckModel.parse(await bottleneck({ sql: world.db.sql, rows, ciCap: 40 }, NOW, hour))
}

test('no look and an hour nobody judged are not known', async () => {
  expect(await read()).toMatchObject({ kind: 'unknown', uses: null, cure: null, lend: null })
  expect(await read(new Date('2026-12-20T03:00:00.000Z'))).toMatchObject({
    kind: 'unknown',
    hour: '2026-12-20T03:00:00.000Z',
    rest: [],
  })
})

test('a judged hour keeps both words once corrected', async () => {
  const hour = new Date('2026-12-25T08:00:00.000Z')
  await world.db.sql`
    INSERT INTO factory.limit_hours (hour, kind, rule_version, corrected_kind, corrected_why, corrected_by, corrected_at)
    VALUES (${hour}, 'processor', 2, 'memory', 'swap was full', 'owner', ${ago(10)})`
  const model = await read(hour)
  expect(model).toMatchObject({ kind: 'memory', corrected: { why: 'swap was full', by: 'owner' } })
  expect(model.corrected?.from).toBe("the mini's processor")
  expect(model.held.totals).toMatchObject([{ kind: 'memory', hours: 1 }])
})

test('each kind has its form', async () => {
  for (const [kind, form] of [
    ['accounts', 'accounts'],
    ['ci', 'ci'],
    ['processor', 'parts'],
    ['ramp', 'parts'],
    ['merge', 'merge'],
    ['places', 'places'],
  ] as const) {
    await world.db.sql`DELETE FROM factory.limit_now`
    await stretch(kind, kind === 'merge' || kind === 'places' ? 'app' : null)
    const model = await read()
    expect([kind, model.uses?.form]).toEqual([kind, form])
  }
})

test("a past hour's places count what waited then, not what waits now", async () => {
  const hour = new Date('2026-12-25T08:00:00.000Z')
  for (const [at, waiting] of [
    [new Date('2026-12-25T08:10:00.000Z'), 6],
    [ago(1), 1],
  ] as const)
    await world.db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${at}, 'claim', 'app', ${waiting}, ${waiting})`
  // more of another project waited for memory then: that is no wait for a place
  await world.db.sql`
    INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
    VALUES (${new Date('2026-12-25T08:10:00.000Z')}, 'memory', 'other', 40, 40)`
  const parts = {
    sets: 6,
    waiting: 10,
    kinds: { claim: { first: 60, any: 60 } },
    projects: { app: 60 },
    lanes: [],
    leading: 'claim',
    merge: null,
    ci: { minutesAtCap: 0, cap: 40, unreadRuns: 0 },
  }
  await world.db.sql`
    INSERT INTO factory.limit_hours (hour, kind, rule_version, figure, unit, parts)
    VALUES (${hour}, 'places', 2, 6, 'sets', ${parts})`
  await stretch('places', 'app')
  expect((await read()).uses).toMatchObject({ form: 'places', waiting: 1 })
  const then = await read(hour)
  // the hour's own wait, and none of today's places, rule or question
  expect(then.uses).toEqual({ form: 'parts', rows: [{ words: 'in line for a place', value: 6, unit: 'Issues' }] })
  expect(then.lend).toBeNull()
  expect(then.words).not.toMatch(/\d/)
})

test('a past hour reads its figures from what is kept of it: the hourly sums, the merges and the CI jobs', async () => {
  const hour = new Date('2026-12-01T08:00:00.000Z')
  const at = (minute: number) => new Date(hour.getTime() + minute * 60_000)
  const judged = async (kind: string) => {
    const parts = {
      sets: 6,
      waiting: 3,
      kinds: {},
      projects: {},
      lanes: [],
      leading: null,
      merge: { project: 'app', minutes: 20 },
      ci: { minutesAtCap: 0, cap: 40, unreadRuns: 0 },
    }
    await world.db.sql`DELETE FROM factory.limit_hours`
    await world.db.sql`
      INSERT INTO factory.limit_hours (hour, kind, rule_version, figure, unit, parts)
      VALUES (${hour}, ${kind}, 2, 6, 'sets', ${parts})`
    return read(hour)
  }
  // the minute samples of that day are gone: one row per repo of a class is left, 9 GB each all hour
  for (const repo of ['one', 'two', 'three'])
    await world.db.sql`
      INSERT INTO factory.host_class_hours (hour, class, repo, tenant, mib_minutes, peak_mib, cpu_seconds, minutes)
      VALUES (${hour}, 'lead', ${repo}, '', ${9 * 1024 * 60}, ${9 * 1024}, 3600, 60)`
  expect((await judged('memory')).uses).toMatchObject({ unit: 'GB', total: 27, rows: [{ name: 'Agents', value: 27 }] })
  expect((await judged('processor')).uses).toMatchObject({ unit: 'cores', total: 3 })
  // the busy CPU no process holds is a class row of its own, and reads in words
  await world.db.sql`
    INSERT INTO factory.host_class_hours (hour, class, repo, tenant, mib_minutes, peak_mib, cpu_seconds, minutes)
    VALUES (${hour}, 'unseen', '', '', 0, 0, 7200, 60)`
  expect((await judged('processor')).uses).toMatchObject({
    total: 5,
    rows: [{ name: 'Agents' }, { name: 'Not in any process' }],
  })

  await world.db.sql`
    INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
    VALUES ('app', ${at(0)}, ${at(5)}, ${at(15)}, 0)`
  expect((await judged('merge')).uses).toEqual({ form: 'merge', merges: 1, checkMinutes: 10, waitMinutes: 5 })

  await world.db.sql`
    INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, queued_at, started_at, finished_at,
      conclusion, job_spans)
    VALUES ('app', 1, 'ci', 'push', 'abc', ${at(0)}, ${at(0)}, ${at(30)}, 'success', ${[
      [at(0).toISOString(), at(30).toISOString()],
      [at(10).toISOString(), at(20).toISOString()],
    ]})`
  expect((await judged('ci')).uses).toEqual({ form: 'ci', peak: 2, cap: 40, minutesAtCap: 0 })
})

test('the places say the rule and the override, and the question ends with an answer', async () => {
  await stretch('places', 'app')
  expect((await read()).uses).toMatchObject({ form: 'places', ruled: 2, override: null })
  expect((await read()).lend).toMatchObject({ on: false, ask: true })

  value(
    await setPlaces(world.deps, { project: 'app', places: 3, until: ago(-600).toISOString(), why: null, by: 'owner' }),
  )
  expect((await read()).uses).toMatchObject({ places: 3, by: 'you', override: { places: 3 } })
  // the stretch names no count (a full lane holds): the room says none either, whatever the places are
  expect((await read()).words).not.toMatch(/\d/)

  value(await setLending(world.deps, { project: 'app', on: false, why: null, by: 'owner' }))
  expect((await read()).lend).toMatchObject({ on: false, ask: false, since: NOW.toISOString() })

  // the orchestrator writing the switch off again, of the project or of all, does not undo his No
  for (const project of ['app', null])
    value(await setLending(world.deps, { project, on: false, why: null, by: 'orchestrator' }))
  expect((await read()).lend).toMatchObject({ on: false, ask: false, by: 'you' })

  value(await setLending(world.deps, { project: 'app', on: true, why: null, by: 'owner' }))
  expect((await read()).lend).toMatchObject({ on: true, ask: false, brought: { stretches: 0, hours: 0 } })

  // the orchestrator switching it off is no answer of his: the question stands, and nothing says he said no
  value(await setLending(world.deps, { project: 'app', on: false, why: null, by: 'orchestrator' }))
  expect((await read()).lend).toMatchObject({ on: false, ask: true, by: 'the orchestrator' })

  // his No for all stands over the orchestrator's off for one project
  value(await setLending(world.deps, { project: null, on: false, why: null, by: 'owner' }))
  value(await setLending(world.deps, { project: 'app', on: false, why: null, by: 'orchestrator' }))
  expect((await read()).lend).toMatchObject({ on: false, ask: false, by: 'you' })
})
