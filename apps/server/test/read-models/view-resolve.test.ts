import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DoneModel, ResolvedView, RoadmapModel, VIEW_READ_IDS, type ViewSpec } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { createApp } from '../../src/api/app.ts'
import { type CheckpointUses } from '../../src/app/checkpoints-uses.ts'
import { showArtifact } from '../../src/app/checkpoints.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { loadOpenProjects } from '../../src/read/work.ts'
import { pick, resolveBlocks, type ViewReader } from '../../src/read/view-resolve.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** `GET /v1/artifacts/:id/view`: a view's bindings read in-process as the caller, a failed one degraded and never invented. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-12-06T12:00:00Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

let db: TestCluster
let app: ReturnType<typeof createApp>
const ids = sequentialIds()
const dir = mkdtempSync(join(tmpdir(), 'view-'))
const blobs = fileBlobStore(join(dir, 'blobs'))

async function closed(id: string, repo: string, title: string, hoursAgo: number) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES (${id}, ${repo}, 'closed', 2, 'done')`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_f${id}`}, ${id}, ${`key_f${id}`}, 'filed', ${JSON.stringify({ repo, title, kind: 'feature', origin: 'factory' })}::text::jsonb, 'factory', ${ago(400)}, 'applied', 1, 'queued')`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_c${id}`}, ${id}, ${`key_c${id}`}, 'closed', '{}'::jsonb, 'factory', ${ago(hoursAgo)}, 'applied', 2, 'working', 'closed', 'done')`
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES (${repo}, ${`row-${id}`}, ${id}, ${ago(400)})`
}

/** An artifact with one revision, as `artifact new` stores it, without the filing around it. */
async function store(repo: string, format: 'view' | 'markdown', content: string): Promise<string> {
  const id = ids.next('artifact')
  const blob = await blobs.put(content)
  if (!blob.ok) throw new Error('blob')
  await postgresUnitOfWork(db.sql, (tx) => ({ checkpoints: postgresCheckpointStore(tx) })).run(
    async ({ checkpoints }) => {
      await checkpoints.insertArtifact({
        id,
        key: key('view-test', id),
        issueId: null,
        repo,
        kind: 'report',
        title: 'a view',
        format,
        author: 'lead',
        createdAt: ago(1),
      })
      await checkpoints.insertRevision({
        artifactId: id,
        n: 1,
        key: key('revision', id, 1),
        blob: blob.value.path,
        sha256: blob.value.sha256,
        bytes: blob.value.bytes,
        note: null,
        createdAt: ago(1),
      })
      return ok(undefined)
    },
  )
  return id
}

const stat = (label: string, read: string, path: string) => ({ label, value: { read, path } })
const view = (...blocks: unknown[]) => JSON.stringify({ version: 1, title: 'a view', blocks })

const get = (path: string, token = TOKENS.owner) =>
  app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))
const opened = async (id: string, token = TOKENS.owner) => {
  const response = await get(`/v1/artifacts/${id}/view`, token)
  expect(response.status).toBe(200)
  return ResolvedView.parse(await response.json())
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const productsFile = join(dir, 'products.json')
  writeFileSync(productsFile, JSON.stringify({ products: [{ name: 'platform', repos: ['app'] }] }))
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    checkpoints: postgresCheckpointStore(tx),
    errands: postgresErrandStore(tx),
    later: postgresLaterStore(tx),
  }))
  const uses = {
    artifact: (input: Parameters<typeof showArtifact>[1]) =>
      showArtifact({ uow, blobs } as Parameters<typeof showArtifact>[0], input),
  } as unknown as CheckpointUses
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    checkpoints: uses,
    openProjects: () => loadOpenProjects(db.sql),
    done: { sql: db.sql, productsFile, now: () => NOW },
    roadmap: { sql: db.sql, productsFile, now: () => NOW },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb, NULL),
    ('work-app', '/work/app', 'file', '{"work": true}'::jsonb, NULL)`
  await closed('issue_1', 'app', 'Plain title one', 5)
  await closed('issue_2', 'app', 'Plain title two', 4)
  await closed('issue_3', 'work-app', 'Secret work title', 3)
})
afterAll(async () => {
  await db.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('a view opened by the owner', () => {
  test('the figures equal those reads called directly, and the sentence is filled from them', async () => {
    const id = await store(
      'app',
      'view',
      view(
        {
          block: 'Headline',
          text: '{shipped} shipped, {dropped} dropped',
          bind: {
            shipped: { read: 'read.done', path: 'totals.shipped' },
            dropped: { read: 'read.done', path: 'totals.dropped' },
          },
        },
        {
          block: 'StatRow',
          stats: [stat('Shipped', 'read.done', 'totals.shipped'), stat('Home target', 'read.roadmap', 'target.home')],
        },
        {
          block: 'DataTable',
          rows: { read: 'read.done', path: 'planned' },
          columns: [
            { title: 'Row', path: 'row' },
            { title: 'Title', path: 'title' },
          ],
        },
      ),
    )
    const direct = DoneModel.parse(await (await get('/v1/done')).json())
    const roadmap = RoadmapModel.parse(await (await get('/v1/roadmap')).json())
    const resolved = await opened(id)

    expect(resolved).toMatchObject({ artifact: id, revision: 1, title: 'a view' })
    expect(direct.totals.shipped).toBe(3)
    const [headline, stats, table] = resolved.blocks
    expect(headline).toMatchObject({
      block: 'Headline',
      status: 'ok',
      text: `${direct.totals.shipped} shipped, ${direct.totals.dropped} dropped`,
    })
    expect(stats).toMatchObject({
      block: 'StatRow',
      status: 'ok',
      stats: [
        { label: 'Shipped', value: direct.totals.shipped },
        { label: 'Home target', value: roadmap.target.home },
      ],
    })
    expect(table).toMatchObject({
      block: 'DataTable',
      status: 'ok',
      columns: ['Row', 'Title'],
      rows: direct.planned.map((line) => [line.row, line.title]),
    })
    expect(resolved.blocks.flatMap((block) => block.bindings).every((binding) => binding.status === 'ok')).toBe(true)
  })

  test('a bad path reports no such path and its block is a table of what resolved; the other blocks stay whole', async () => {
    const id = await store(
      'app',
      'view',
      view(
        {
          block: 'StatRow',
          stats: [stat('Shipped', 'read.done', 'totals.shipped'), stat('Nothing', 'read.done', 'totals.nope')],
        },
        { block: 'StatRow', stats: [stat('Dropped', 'read.done', 'totals.dropped')] },
      ),
    )
    const [broken, whole] = (await opened(id)).blocks
    expect(broken).toMatchObject({ status: 'degraded' })
    expect(broken?.bindings.map((binding) => [binding.label, binding.status])).toEqual([
      ['Shipped', 'ok'],
      ['Nothing', 'no_such_path'],
    ])
    expect(broken?.bindings[1]?.detail).toContain('nope')
    expect(broken?.table).toEqual({
      columns: ['figure', 'value', 'status'],
      rows: [
        ['Shipped', 3, 'ok'],
        ['Nothing', null, 'no_such_path'],
      ],
    })
    expect(broken && 'stats' in broken).toBe(false)
    expect(whole).toMatchObject({ status: 'ok', stats: [{ label: 'Dropped', value: 0 }] })
  })

  test('a failing read, an unknown read and a figure that is a list leave the other blocks intact', async () => {
    // read.kpis answers 503 here: the read models are not wired in this app
    const id = await store(
      'app',
      'view',
      view(
        { block: 'StatRow', stats: [stat('Kpi', 'read.kpis', 'kpis.0.value')] },
        { block: 'StatRow', stats: [stat('Gone', 'read.removed', 'x')] },
        { block: 'StatRow', stats: [stat('A list', 'read.done', 'planned')] },
        { block: 'BarList', rows: { read: 'read.kpis', path: 'kpis' }, label: 'label', value: 'value' },
        { block: 'Text', text: 'plain words' },
        { block: 'StatRow', stats: [stat('Shipped', 'read.done', 'totals.shipped')] },
      ),
    )
    const blocks = (await opened(id)).blocks
    expect(blocks.map((block) => block.status)).toEqual(['degraded', 'degraded', 'degraded', 'degraded', 'ok', 'ok'])
    expect(blocks[0]?.bindings[0]).toMatchObject({
      status: 'read_failed',
      detail: 'read.kpis answered 503 unavailable',
    })
    expect(blocks[1]?.bindings[0]).toMatchObject({ status: 'read_failed' })
    expect(blocks[2]?.bindings[0]).toMatchObject({ status: 'no_such_path' })
    expect(blocks[3]).toMatchObject({ table: { rows: [] } })
    expect(blocks[4]).toMatchObject({ text: 'plain words' })
    expect(blocks[5]).toMatchObject({ stats: [{ label: 'Shipped', value: 3 }] })
  })

  test('only a view opens as one, and an unknown id is not found', async () => {
    const markdown = await store('app', 'markdown', '# a page')
    const refused = await get(`/v1/artifacts/${markdown}/view`)
    expect(refused.status).toBe(422)
    expect(await refused.json()).toMatchObject({ code: 'not_a_view' })
    expect((await get('/v1/artifacts/artifact_missing/view')).status).toBe(404)
    expect((await get('/v1/artifacts/nonsense/view')).status).toBe(404)
    const broken = await store('app', 'view', '{"version":1,"title":"t","blocks":[{"block":"Nope"}]}')
    expect(((await (await get(`/v1/artifacts/${broken}/view`)).json()) as { code: string }).code).toBe('invalid_view')
  })
})

describe('a view opened by the read token', () => {
  const titles = view({
    block: 'DataTable',
    rows: { read: 'read.done', path: 'planned' },
    columns: [{ title: 'Title', path: 'title' }],
  })

  test('the reads keep their redaction: a work repo field never reaches it', async () => {
    const id = await store('app', 'view', titles)
    const owner = await opened(id)
    const read = await opened(id, TOKENS.read)
    expect(JSON.stringify(owner)).toContain('Secret work title')
    expect(JSON.stringify(read)).not.toContain('Secret work title')
    expect(JSON.stringify(read)).toContain('Work in a private repository')
    expect(JSON.stringify(read)).toContain('Plain title one')
  })

  test('the artifact is as visible to it as by id: a work repo is not found', async () => {
    const work = await store('work-app', 'view', titles)
    expect((await get(`/v1/artifacts/${work}/view`, TOKENS.read)).status).toBe(404)
    expect((await get(`/v1/artifacts/${work}/view`)).status).toBe(200)
  })

  test('a reading is served for 60 seconds to the same caller only', async () => {
    const id = await store('app', 'view', titles)
    const first = await opened(id)
    const again = await opened(id)
    expect(again.resolvedAt).toBe(first.resolvedAt)
    const read = await opened(id, TOKENS.read)
    expect(JSON.stringify(read.blocks)).not.toBe(JSON.stringify(first.blocks))
  })
})

test('every read a view may bind to has a GET route', () => {
  const ids = new Set(
    app.routes.flatMap((route) => {
      const id: unknown = route.hooks?.detail?.operationId
      return route.method === 'GET' && typeof id === 'string' ? [id] : []
    }),
  )
  expect(VIEW_READ_IDS.filter((read) => !ids.has(read))).toEqual([])
})

describe('the resolver', () => {
  const spec = (...blocks: unknown[]) => ({ version: 1, title: 't', blocks }) as ViewSpec

  test('a path walks objects and list indexes and says where it stopped', () => {
    const answer = { a: { b: [{ c: 1 }, { c: 2 }] }, n: null }
    expect(pick(answer, 'a.b.1.c')).toEqual({ ok: true, value: 2 })
    expect(pick(answer, '')).toEqual({ ok: true, value: answer })
    expect(pick(answer, 'a.x')).toMatchObject({ ok: false, detail: 'no x at "a"' })
    expect(pick(answer, 'a.b.5')).toMatchObject({ ok: false })
    expect(pick(answer, 'n.x')).toMatchObject({ ok: false, detail: expect.stringContaining('null') })
    expect(pick(answer, 'a.b.0.c.d')).toMatchObject({ ok: false })
  })

  test('a read several bindings share runs once, a throwing read is a failed binding', async () => {
    const calls: string[] = []
    const read: ViewReader = async (id, args) => {
      calls.push(`${id} ${JSON.stringify(args)}`)
      if (id === 'read.kpis') throw new Error('boom')
      return {
        ok: true,
        value: {
          x: 1,
          y: 2,
          rows: [
            { n: 'a', v: 3 },
            { n: 'b', v: 'text' },
            { n: 'c', v: 1 },
          ],
        },
      }
    }
    const blocks = await resolveBlocks(
      spec(
        { block: 'StatRow', stats: [stat('X', 'read.flow', 'x'), stat('Y', 'read.flow', 'y')] },
        { block: 'BarList', rows: { read: 'read.flow', path: 'rows' }, label: 'n', value: 'v', limit: 1 },
        { block: 'Text', text: '{{literal}} {k}', bind: { k: { read: 'read.kpis', path: 'k' } } },
      ),
      read,
    )
    expect(calls).toEqual(['read.flow {}', 'read.kpis {}'])
    // a row whose value is no number is left out, never made into one
    expect(blocks[1]).toMatchObject({ status: 'ok', rows: [{ label: 'a', value: 3 }] })
    expect(blocks[2]).toMatchObject({ status: 'degraded', bindings: [{ status: 'read_failed', detail: 'boom' }] })
  })

  test('bindings and the degraded table keep the declared order whichever read answers first', async () => {
    const read: ViewReader = async (id, args) => {
      await new Promise((resolve) => setTimeout(resolve, args.slow === true ? 20 : 0))
      return args.slow === true ? { ok: true, value: { v: 1 } } : { ok: false, detail: `${id} failed` }
    }
    const [stats] = await resolveBlocks(
      spec({
        block: 'StatRow',
        stats: [
          { label: 'Slow', value: { read: 'read.flow', args: { slow: true }, path: 'v' } },
          { label: 'Fast', value: { read: 'read.flow', args: { slow: false }, path: 'v' } },
        ],
      }),
      read,
    )
    expect(stats?.bindings.map((binding) => binding.label)).toEqual(['Slow', 'Fast'])
    expect(stats?.table?.rows.map((row) => row[0])).toEqual(['Slow', 'Fast'])
  })

  test('Lines with one failing series keep the rows of the other in the table', async () => {
    const read: ViewReader = async (id, args) =>
      args.ok === true ? { ok: true, value: [{ t: 1, v: 5 }] } : { ok: false, detail: `${id} failed` }
    const [lines] = await resolveBlocks(
      spec({
        block: 'Lines',
        series: [
          { label: 'Good', points: { read: 'read.flow', args: { ok: true }, path: '' }, x: 't', y: 'v' },
          { label: 'Bad', points: { read: 'read.flow', args: { ok: false }, path: '' }, x: 't', y: 'v' },
        ],
      }),
      read,
    )
    expect(lines).toMatchObject({
      status: 'degraded',
      table: { columns: ['series', 'x', 'y'], rows: [['Good', 1, 5]] },
    })
  })

  test('a sentence is never written around a null figure; a tile keeps it', async () => {
    const hours = { read: 'read.runway', path: 'all.hours' } as const
    const view = spec(
      { block: 'Headline', text: 'Work for {hours} h, then idle', bind: { hours } },
      { block: 'Text', text: '{hours} h left', bind: { hours } },
      { block: 'StatRow', stats: [{ label: 'Hours', value: hours }] },
    )
    const runway =
      (value: number | null): ViewReader =>
      async () => ({ ok: true, value: { all: { hours: value } } })

    const [headline, text, stats] = await resolveBlocks(view, runway(null))
    for (const block of [headline, text]) {
      expect(block).toMatchObject({ status: 'degraded', bindings: [{ label: 'hours', status: 'no_such_path' }] })
      expect(block?.table?.rows).toEqual([['hours', null, 'no_such_path']])
      expect(block && 'text' in block).toBe(false)
    }
    expect(JSON.stringify([headline, text, stats])).not.toContain('none')
    expect(stats).toMatchObject({ status: 'ok', stats: [{ label: 'Hours', value: null }] })

    const [filled] = await resolveBlocks(view, runway(12))
    expect(filled).toMatchObject({ status: 'ok', text: 'Work for 12 h, then idle' })
  })
})
