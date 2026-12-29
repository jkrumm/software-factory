import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { type LimitKind, LIMIT_KINDS, LimitReply, LimitsView } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { limitHours } from '../../src/app/limit-hours.ts'
import { composeUow } from '../../src/compose-store.ts'
import { type HourInput, judgeHour, liveWindows, type SampleSet } from '../../src/domains/improve/limit-hour.ts'
import type { ProjectLine } from '../../src/domains/improve/limit-now.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const MINUTE = 60_000
const HOUR = new Date('2026-12-25T10:00:00.000Z')
const at = (minutes: number): Date => new Date(HOUR.getTime() + minutes * MINUTE)

type Reasons = Record<string, number | { first: number; any: number }>

/** Twelve sets of ten waiting Issues, each held by the given reasons. */
const sets = (reasons: Reasons, more: Partial<SampleSet> = {}, n = 12): SampleSet[] =>
  Array.from({ length: n }, (_, i) => ({
    at: at(i * 5),
    total: 10,
    quiet: false,
    rows: Object.entries(reasons).map(([kind, held]) => ({
      kind,
      project: 'software-factory',
      ...(typeof held === 'number' ? { first: held, any: held } : held),
    })),
    ...more,
  }))

const input = (over: Partial<HourInput> = {}): HourInput => ({
  hour: HOUR,
  sets: sets({ doctor: 10 }),
  windows: [],
  ci: { minutesAtCap: 0, capJobs: 40, unreadRuns: 0 },
  lanes: [],
  ownCaps: [],
  before: null,
  ...over,
})
const kindsOf = (over: Partial<HourInput>): [string, string | null] => {
  const verdict = judgeHour(input(over))
  return [verdict.kind, verdict.second]
}

/** A project's window held the whole hour while one land waited for it, and then the next. */
const saturated = [
  { project: 'a', requestedAt: at(-5), acquiredAt: at(-1), releasedAt: at(30) },
  { project: 'a', requestedAt: at(-2), acquiredAt: at(30), releasedAt: at(62) },
  { project: 'a', requestedAt: at(20), acquiredAt: at(62), releasedAt: at(70) },
]

describe('the rule of an hour', () => {
  test('one case per kind', () => {
    const cases: [LimitKind, Partial<HourInput>][] = [
      ['quiet', { sets: sets({ window: 10 }, { quiet: true }) }],
      ['idle', { sets: sets({}, { total: 0 }) }],
      ['memory', { sets: [...sets({ memory: 1 }, {}, 3), ...sets({ doctor: 10 }, {}, 9)] }],
      ['accounts', { sets: sets({ window: 6 }) }],
      ['places', { sets: sets({ claim: { first: 4, any: 7 } }) }],
      ['merge', { windows: saturated }],
      ['ci', { ci: { minutesAtCap: 10, capJobs: 40, unreadRuns: 0 } }],
      ['processor', { sets: sets({ load: 3, tests: 3 }) }],
      ['ramp', { sets: sets({ aim: 4, boot: 2 }) }],
      ['other', {}],
      ['unknown', { sets: sets({ window: 10 }, {}, 5) }],
    ]
    expect(cases.map(([, over]) => judgeHour(input(over)).kind)).toEqual(cases.map(([kind]) => kind))
    expect(cases.map(([kind]) => kind)).toEqual([...LIMIT_KINDS])
  })

  test("the places verdict names its project, and says whether the owner's cap set it", () => {
    const places = sets({ claim: { first: 4, any: 7 } })
    expect(judgeHour(input({ sets: places, ownCaps: ['software-factory'] })).parts.places).toEqual({
      project: 'software-factory',
      ruled: true,
    })
    expect(judgeHour(input({ sets: places })).parts.places).toEqual({ project: 'software-factory', ruled: false })
    expect(judgeHour(input({ sets: sets({ window: 6 }), ownCaps: ['software-factory'] })).parts.places).toBeNull()
  })

  test('two kinds that fit: the first wins and the next is the second', () => {
    expect(kindsOf({ sets: sets({ window: 8 }), ci: { minutesAtCap: 30, capJobs: 40, unreadRuns: 0 } })).toEqual([
      'accounts',
      'ci',
    ])
    expect(kindsOf({ sets: sets({ window: 6, lane: { first: 0, any: 6 } }) })).toEqual(['accounts', 'places'])
  })

  test('the lead aim over a load past its ceiling is the processor, under it the pace of starts', () => {
    expect(judgeHour(input({ sets: sets({ aim: 9 }, { loadOver: true }) })).kind).toBe('processor')
    expect(judgeHour(input({ sets: sets({ aim: 9 }, { loadOver: false }) })).kind).toBe('ramp')
  })

  test('places join claim and lane, over projects and within one', () => {
    const held = (rows: SampleSet['rows']) => judgeHour(input({ sets: sets({}, { rows }) })).kind
    const row = (kind: string, project: string, first: number, any = first) => ({ kind, project, first, any })
    expect(held([row('claim', 'a', 4), row('lane', 'b', 4)])).toBe('places')
    expect(held([row('claim', 'a', 3), row('lane', 'a', 3)])).toBe('places')
    expect(held([row('claim', 'a', 0, 5), row('lane', 'a', 0, 5)])).toBe('other')
  })

  test('places give way to a host reason that is first for most', () => {
    expect(kindsOf({ sets: sets({ load: { first: 6, any: 6 }, claim: { first: 0, any: 9 } }) })).toEqual([
      'processor',
      null,
    ])
  })

  test('a window held most of the hour with nobody waiting is no merge limit', () => {
    // the second land asks only when the first is done: held, with nobody waiting
    const windows = [
      { project: 'a', requestedAt: at(-5), acquiredAt: at(-1), releasedAt: at(30) },
      { project: 'a', requestedAt: at(30), acquiredAt: at(30), releasedAt: at(62) },
    ]
    expect(kindsOf({ windows })[0]).toBe('other')
  })

  test('an hour with no samples is unknown, with its sets counted', () => {
    const verdict = judgeHour(input({ sets: [], ci: { minutesAtCap: 60, capJobs: 40, unreadRuns: 2 } }))
    expect(verdict).toMatchObject({ kind: 'unknown', second: null, since: null, parts: { sets: 0 } })
    expect(verdict.parts.ci).toEqual({ minutesAtCap: 60, cap: 40, unreadRuns: 2 })
  })

  test('an Issue first held by a drain is no Issue waiting for room', () => {
    const drained = (n: number) => sets({ drain: { first: n, any: n } }, { total: n })
    expect(judgeHour(input({ sets: drained(8) })).kind).toBe('idle')
    const withPlaces = sets({ claim: { first: 3, any: 3 }, drain: { first: 8, any: 8 } }, { total: 11 })
    expect(judgeHour(input({ sets: withPlaces })).kind).toBe('places')
    const verdict = judgeHour(input({ sets: drained(8) }))
    expect(verdict.parts).toMatchObject({ waiting: 0, leading: null, kinds: { drain: { first: 96, any: 96 } } })
    expect(verdict.parts.projects).toEqual({})
  })

  test('the since of an unchanged kind is kept from the hour before', () => {
    const since = at(-90)
    const same = judgeHour(input({ sets: sets({ window: 9 }), before: { kind: 'accounts', since } }))
    const other = judgeHour(input({ sets: sets({ window: 9 }), before: { kind: 'ci', since } }))
    expect([same.since, other.since]).toEqual([since, HOUR])
  })
})

const TOKENS = { owner: 'owner-token-0000000001', agent: 'agent-token-000000000001', read: 'read-token-0000000000001' }

let db: TestCluster
let app: ReturnType<typeof createApp>
let limits: ReturnType<typeof limitHours>
let now = at(150)

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  now = at(150)
  limits = limitHours({ uow: composeUow(db.sql), sql: db.sql, clock: { now: () => now }, ciCapJobs: 40 })
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    limits,
    log: () => {},
  })
})

const call = (who: keyof typeof TOKENS, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/limits${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
const list = async (hours = 2) => LimitsView.parse(await (await call('owner', `?hours=${hours}`)).json()).limits
/** The row of `HOUR` in the last hours. */
const first = async () => (await list()).find((row) => row.hour === HOUR.toISOString())
const correct = async (hour: string, kind: string) =>
  LimitReply.parse(await (await call('agent', `/${hour}/correct`, { kind, why: 'read by hand' })).json()).limit

/** One set every five minutes of the hour from `HOUR`: nine of ten Issues held by the account window. */
async function sample() {
  for (let i = 0; i < 12; i++) {
    await db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${at(i * 5)}, 'window', 'software-factory', 9, 9), (${at(i * 5)}, 'total', '', 10, 10)`
  }
}

/** Twelve sets of the hour: four of ten Issues held by the places of software-factory, seven of them waiting for its places. */
async function claimSets() {
  for (let i = 0; i < 12; i++) {
    await db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${at(i * 5)}, 'claim', 'software-factory', 4, 7), (${at(i * 5)}, 'total', '', 10, 10)`
  }
}

describe('the stored hours', () => {
  test('an hour is judged 90 minutes after its end, once, from a run that ends after it too', async () => {
    await sample()
    await db.sql`
      INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, queued_at, started_at, finished_at, conclusion,
        job_spans, jobs_read_at)
      SELECT 'r', 1, 'ci', 'push', 'abc', ${at(30)}, ${at(30)}, ${at(80)}, 'success',
        jsonb_agg(jsonb_build_array(${at(40).toISOString()}::text, ${at(75).toISOString()}::text)), ${at(81)}
      FROM generate_series(1, 40)`
    now = at(149)
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 0 })
    expect(await first()).toMatchObject({ judged: false, kind: null })
    now = at(150)
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 1 })
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 0 })
    expect(await first()).toMatchObject({
      judged: true,
      kind: 'accounts',
      second: 'ci',
      figure: 12,
      unit: 'sets',
      threshold: 6,
      since: HOUR.toISOString(),
      share: 1,
      ruleVersion: 3,
      parts: { sets: 12, waiting: 10, ci: { minutesAtCap: 20 }, leading: 'window' },
      corrected: null,
    })
  })

  test("the load of a set's minute is read from the host samples", async () => {
    for (let i = 0; i < 12; i++) {
      await db.sql`
        INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
        VALUES (${at(i * 5)}, 'aim', 'software-factory', 9, 9), (${at(i * 5)}, 'total', '', 10, 10)`
      await db.sql`
        INSERT INTO factory.host_samples (at, load, load_ceiling) VALUES (${at(i * 5)}, 68.5, 36)`
    }
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 1 })
    expect(await first()).toMatchObject({ kind: 'processor' })
  })

  test('a missed hour with no samples is judged later, as unknown', async () => {
    await sample()
    now = at(270)
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 3 })
    expect((await list(4)).map((row) => row.kind)).toEqual([null, 'unknown', 'unknown', 'accounts'])
  })

  test('a correction is taken off again, and an hour only corrected is left for the rule', async () => {
    await sample()
    await correct('2026-12-25T10', 'processor')
    const undo = () =>
      app.handle(
        new Request('http://localhost/v1/limits/2026-12-25T10/correct', {
          method: 'DELETE',
          headers: { authorization: `Bearer ${TOKENS.owner}` },
        }),
      )
    expect(LimitReply.parse(await (await undo()).json()).limit).toMatchObject({ judged: false, corrected: null })
    await limits.judgeDue()
    await correct('2026-12-25T10', 'processor')
    expect(LimitReply.parse(await (await undo()).json()).limit).toMatchObject({ kind: 'accounts', corrected: null })
  })

  test('a correction stands beside the verdict, before the rule judged or after it', async () => {
    await sample()
    const early = await correct('2026-12-25T10', 'processor')
    expect(early).toMatchObject({ judged: false, corrected: { kind: 'processor', by: 'agent' } })
    await limits.judgeDue()
    const judged = await first()
    expect(judged).toMatchObject({ kind: 'accounts', corrected: { kind: 'processor', why: 'read by hand' } })
    now = at(160)
    expect(await correct('2026-12-25T10', 'processor')).toEqual(judged as never)
    const again = await correct('2026-12-25T10:00:00Z', 'merge')
    expect([again.kind, again.corrected?.kind]).toEqual(['accounts', 'merge'])
  })

  test("an owner's cap that ended inside the hour is still his rule when the hour is judged", async () => {
    await claimSets()
    // the sweep drops the override once it ends; its change ends at the same time and keeps the cap's span
    await db.sql`
      INSERT INTO factory.machine_changes (key, at, what, project, by, figure, source, kind, ended_at)
      VALUES ('queue places: software-factory 3', ${at(-10)}, 'queue places: software-factory 3', 'software-factory',
        'owner', '', 'queue places', 'order', ${at(20)})`
    now = at(150)
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 1 })
    expect(await first()).toMatchObject({
      kind: 'places',
      parts: { places: { project: 'software-factory', ruled: true } },
    })
  })

  test('an automatic count of places is not his rule', async () => {
    await claimSets()
    now = at(150)
    expect(await limits.judgeDue()).toEqual({ ok: true, value: 1 })
    expect(await first()).toMatchObject({
      kind: 'places',
      parts: { places: { project: 'software-factory', ruled: false } },
    })
  })

  test('a correction of an hour with no row makes one', async () => {
    const made = await correct('2026-12-20T03', 'quiet')
    expect(made).toMatchObject({ hour: '2026-12-20T03:00:00.000Z', judged: false, corrected: { kind: 'quiet' } })
    const rows = await db.sql`SELECT kind, rule_version FROM factory.limit_hours`
    expect([...rows]).toEqual([{ kind: 'unknown', rule_version: null }])
  })

  test('an unknown kind is refused with the list, an unfinished hour too, and the read token sees nothing', async () => {
    const refused = await call('owner', '/2026-12-25T10/correct', { kind: 'cpu', why: 'x' })
    expect(refused.status).toBe(422)
    const text = await refused.text()
    for (const kind of LIMIT_KINDS) expect(text).toContain(kind)
    expect((await call('owner', '/2026-12-25T12/correct', { kind: 'ci', why: 'x' })).status).toBe(422)
    expect((await call('read', '')).status).toBe(403)
  })
})

describe('the live merge line counts into the running hour once', () => {
  const merged = (windows: HourInput['windows']) => judgeHour(input({ windows })).parts.merge

  test('a held window with a waiter and no finished row gives its minutes', () => {
    const line: ProjectLine = { project: 'app', holder: { pid: 1, since: at(20) }, inLine: 1, oldestAt: at(5) }
    expect(merged(liveWindows([line], at(40)))).toEqual({ project: 'app', minutes: 20 })
  })

  test('a finished window and the live one are not counted twice', () => {
    const finished = { project: 'app', requestedAt: at(5), acquiredAt: at(10), releasedAt: at(30) }
    const line: ProjectLine = { project: 'app', holder: { pid: 2, since: at(30) }, inLine: 1, oldestAt: at(25) }
    expect(merged([finished, ...liveWindows([line], at(40))])).toEqual({ project: 'app', minutes: 15 })
  })

  test('a land that waited, took the window, and holds it with nobody behind is counted from its ask', () => {
    // A held the window from 10:00 to 10:30; B asked at 10:05, took it at 10:30 and holds it now
    const finished = { project: 'app', requestedAt: at(-5), acquiredAt: at(0), releasedAt: at(30) }
    const line: ProjectLine = {
      project: 'app',
      holder: { pid: 2, since: at(30), askedAt: at(5) },
      inLine: 0,
      oldestAt: null,
    }
    expect(merged([finished, ...liveWindows([line], at(40))])).toEqual({ project: 'app', minutes: 25 })
  })

  test('an empty line in a running hour holds no window and no waiter', () => {
    const line: ProjectLine = { project: 'app', holder: null, inLine: 0, oldestAt: null }
    expect(liveWindows([line], at(40))).toEqual([])
    expect(merged(liveWindows([line], at(40)))).toBeNull()
  })
})
