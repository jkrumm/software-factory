import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { type LimitKind, LimitNowReply, NowModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { limitNowLook } from '../../src/app/limit-now.ts'
import { composeUow } from '../../src/compose-store.ts'
import { readNowInput } from '../../src/read/limit-now.ts'
import type { SampleSet } from '../../src/domains/improve/limit-hour.ts'
import {
  limitNow,
  type NowInput,
  nextStretch,
  type OpenStretch,
  type ProjectLine,
} from '../../src/domains/improve/limit-now.ts'
import { ok, err, portError } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const MINUTE = 60_000
const NOW = new Date('2026-12-25T10:30:00.000Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * MINUTE)

type Reasons = Record<string, number | { first: number; any: number }>

/** Six sets of ten waiting Issues, the last one a minute old. */
const sets = (reasons: Reasons, more: Partial<SampleSet> = {}, n = 6): SampleSet[] =>
  Array.from({ length: n }, (_, i) => ({
    at: ago((n - 1 - i) * 5 + 1),
    total: 10,
    quiet: false,
    rows: Object.entries(reasons).map(([kind, held]) => ({
      kind,
      project: 'software-factory',
      ...(typeof held === 'number' ? { first: held, any: held } : held),
    })),
    ...more,
  }))

const line = (over: Partial<ProjectLine> = {}): ProjectLine => ({
  project: 'software-factory',
  holder: { pid: 1, since: ago(4) },
  inLine: 3,
  oldestAt: ago(6),
  ...over,
})

const input = (over: Partial<NowInput> = {}): NowInput => ({
  now: NOW,
  sets: sets({ doctor: 10 }),
  lastSample: ago(1),
  lines: [],
  places: new Map([['software-factory', { places: 2, ruled: true }]]),
  ...over,
})
const top = (over: Partial<NowInput> = {}) => limitNow(input(over)).fits[0]

describe('the rule of this minute', () => {
  test('one case per kind, in the order of the hour', () => {
    const cases: [LimitKind, Partial<NowInput>][] = [
      ['quiet', { sets: sets({ window: 10 }, { quiet: true }) }],
      ['idle', { sets: sets({}, { total: 0 }) }],
      ['memory', { sets: [...sets({ memory: 1 }, {}, 2), ...sets({ doctor: 10 }, {}, 4)] }],
      ['accounts', { sets: sets({ window: 6 }) }],
      ['places', { sets: sets({ claim: { first: 4, any: 7 } }) }],
      ['merge', { lines: [line()] }],
      ['processor', { sets: sets({ load: 3, tests: 3 }) }],
      ['ramp', { sets: sets({ aim: 4, boot: 2 }) }],
      ['other', {}],
      ['unknown', { sets: [], lastSample: ago(16) }],
    ]
    expect(cases.map(([, over]) => top(over).kind)).toEqual(cases.map(([kind]) => kind))
  })

  test('places and the merge line name their project', () => {
    expect(top({ sets: sets({ claim: 7 }) })).toMatchObject({
      project: 'software-factory',
      places: { places: 2, ruled: true },
    })
    expect(top({ lines: [line()] }).project).toBe('software-factory')
  })

  test('a full lane states no places count, and an Issue both hold counts once', () => {
    expect(top({ sets: sets({ lane: 7 }) })).toMatchObject({ kind: 'places', places: null })
    const rows = (kind: string, project: string, first: number, any: number) => ({ kind, project, first, any })
    const twice = [rows('claim', 'a', 4, 4), rows('lane', 'a', 0, 4), rows('claim', 'b', 6, 6)]
    expect(top({ sets: sets({}, { rows: twice }) }).project).toBe('b')
  })

  test('a merge line holds with three lands in line, or the oldest 15 minutes there, and a held window', () => {
    const kind = (over: Partial<ProjectLine>) => top({ lines: [line(over)] }).kind
    expect(kind({ inLine: 2, oldestAt: ago(14) })).toBe('other')
    expect(kind({ inLine: 1, oldestAt: ago(15) })).toBe('merge')
    expect(kind({ holder: null })).toBe('other')
  })

  test('a merge line that does not answer is not judged, and the proof says so', () => {
    expect(top({ lines: null })).toMatchObject({ kind: 'other' })
    expect(top({ lines: null }).proof).toContainEqual({
      words: 'merge lines not read in this look',
      value: 1,
      unit: 'looks',
    })
  })

  test('only drained Issues waiting: idle, and no Issue waits for room', () => {
    const drained = sets({ drain: { first: 8, any: 8 } }, { total: 8 })
    const look = limitNow(input({ sets: drained }))
    expect(look.fits[0].kind).toBe('idle')
    expect(look.fits[0].proof).toContainEqual({ words: 'Issues waiting for room', value: 0, unit: 'Issues' })
  })

  test('samples 16 minutes old are unknown, since the last one', () => {
    const look = limitNow(input({ sets: sets({ window: 10 }), lastSample: ago(16) }))
    expect([look.fits[0].kind, look.unknownSince]).toEqual(['unknown', ago(16)])
  })
})

describe('the stretches', () => {
  const open: OpenStretch = {
    kind: 'accounts',
    project: null,
    since: ago(60),
    places: null,
    proof: [],
    candidate: null,
  }
  const ramp = limitNow(input({ sets: sets({ aim: 6 }) }))
  const accounts = limitNow(input({ sets: sets({ window: 6 }) }))

  test('a kind that flickers for one look takes nothing over', () => {
    const one = nextStretch(open, ramp, NOW)
    expect([one.takeover, one.stretch.kind, one.stretch.candidate?.kind]).toEqual([false, 'accounts', 'ramp'])
    const back = nextStretch(one.stretch, accounts, new Date(NOW.getTime() + MINUTE))
    expect([back.stretch.kind, back.stretch.candidate]).toEqual(['accounts', null])
  })

  test('a kind that fits in two looks five minutes apart takes over, since its first look', () => {
    const one = nextStretch(open, ramp, NOW)
    expect(nextStretch(one.stretch, ramp, new Date(NOW.getTime() + 4 * MINUTE)).takeover).toBe(false)
    const two = nextStretch(one.stretch, ramp, new Date(NOW.getTime() + 5 * MINUTE))
    expect([two.takeover, two.stretch.kind, two.stretch.since]).toEqual([true, 'ramp', NOW])
  })

  test('unknown takes over and gives way at once', () => {
    const gone = nextStretch(open, limitNow(input({ sets: [], lastSample: ago(16) })), NOW)
    expect([gone.takeover, gone.stretch.kind, gone.stretch.since]).toEqual([true, 'unknown', ago(16)])
    expect(nextStretch(gone.stretch, ramp, NOW).stretch.kind).toBe('ramp')
  })
})

const TOKENS = { owner: 'owner-token-0000000001', read: 'read-token-0000000000001' }

let db: TestCluster
let app: ReturnType<typeof createApp>
let now = NOW

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  now = NOW
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    readModels: { sql: db.sql, now: () => now },
    log: () => {},
  })
})

const get = (path: string, who: keyof typeof TOKENS = 'owner') =>
  app.handle(new Request(`http://localhost/v1/${path}`, { headers: { authorization: `Bearer ${TOKENS[who]}` } }))
const read = async () => LimitNowReply.parse(await (await get('limit')).json()).limit
const look = (lines: readonly ProjectLine[] | null) =>
  limitNowLook({
    uow: composeUow(db.sql),
    sql: db.sql,
    clock: { now: () => now },
    mergeLines: { lines: async () => (lines ? ok(lines) : err(portError('timeout', 'ps did not answer'))) },
  })

describe('the stored minute', () => {
  test('a look is stored, read, and said by /v1/now; a stale one is unknown', async () => {
    expect(await read()).toBeNull()
    for (let i = 0; i < 6; i++)
      await db.sql`
        INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
        VALUES (${ago(i * 5 + 1)}, 'window', 'nobody', 9, 9), (${ago(i * 5 + 1)}, 'total', '', 10, 10)`
    expect((await look(null)).ok).toBe(true)
    expect(await read()).toMatchObject({ kind: 'accounts', words: 'the account windows', project: null })
    expect(NowModel.parse(await (await get('now')).json()).limit?.kind).toBe('accounts')
    now = new Date(NOW.getTime() + 20 * MINUTE)
    expect(await read()).toMatchObject({ kind: 'unknown', since: NOW.toISOString() })
    expect((await look([])).ok).toBe(true)
    const rows = await db.sql`SELECT kind, ended_at IS NULL AS open FROM factory.limit_now ORDER BY id`
    expect([...rows]).toEqual([
      { kind: 'accounts', open: false },
      { kind: 'unknown', open: true },
    ])
    expect((await get('limit', 'read')).status).toBe(403)
  })

  test("only the owner's own override of places is his rule, and a takeover leaves no overlap", async () => {
    await db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project, synced_at)
      VALUES ('a', '/r/a', 'file', '{"leads": 4, "ship": [{"via": "pr"}]}'::jsonb, ${NOW})`
    const ruledBy = async (by: string) => {
      await db.sql`DELETE FROM factory.queue_places`
      await db.sql`
        INSERT INTO factory.queue_places (project, places, until, by, at)
        VALUES ('a', 3, ${new Date(NOW.getTime() + 60 * MINUTE)}, ${by}, ${NOW})`
      return (await readNowInput(db.sql, NOW)).places.get('a')
    }
    expect(await ruledBy('orchestrator')).toEqual({ places: 3, ruled: false })
    expect(await ruledBy('owner:hermes')).toEqual({ places: 3, ruled: true })
    await db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count) VALUES (${ago(1)}, 'total', '', 0, 0)`
    await look([])
    for (const minutes of [6, 11, 16]) {
      now = new Date(NOW.getTime() + minutes * MINUTE)
      await db.sql`
        INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
        VALUES (${now}, 'window', 'a', 9, 9), (${now}, 'total', '', 10, 10)`
      await look([])
    }
    const rows = await db.sql`SELECT since, ended_at FROM factory.limit_now ORDER BY id`
    expect(rows).toHaveLength(2)
    expect(rows[0].ended_at).toEqual(rows[1].since)
  })
})
