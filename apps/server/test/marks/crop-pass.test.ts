import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { createApp } from '../../src/api/app.ts'
import { fileIssue } from '../../src/app/issues.ts'
import { markCropsPass } from '../../src/app/loops/mark-crops.ts'
import { marksVerbs } from '../../src/app/marks-verbs.ts'
import { composeUow } from '../../src/compose-store.ts'
import { markKey } from '../../src/domains/marks/mark.ts'
import type { CropRequest, MarkStore } from '../../src/domains/marks/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const REPO = 'software-factory'
const T0 = new Date('2026-12-20T10:00:00Z')
const TOKENS = {
  owner: 'owner-token-0000000001',
  orchestrator: 'orchestrator-token-000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
}

let db: TestCluster
let store: MarkStore
let dir: string

beforeAll(async () => {
  db = await startMigratedCluster()
  store = postgresMarkStore(db.sql)
  dir = await mkdtemp(join(tmpdir(), 'mark-crops-'))
})
afterAll(async () => {
  await db.stop()
  await rm(dir, { recursive: true, force: true })
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  await postgresPlanningStore(db.sql).saveProject({
    name: REPO,
    repo: `/src/${REPO}`,
    source: 'file',
    project: defaultProject(REPO),
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: T0,
  })
})

async function issue(): Promise<IssueId> {
  const filed = await fileIssue(
    { uow: composeUow(db.sql), clock: fixedClock(T0), ids: sequentialIds() },
    {
      key: key('filed', 'crops'),
      event: { kind: 'filed', payload: { repo: REPO, title: 'marks', kind: 'bug', origin: 'you' }, actor: 'factory' },
    },
  )
  if (!filed.ok) throw new Error(JSON.stringify(filed.error))
  return filed.value.issue.id
}

/** The Issue closed done after a ship: what was asked for is on the default branch. */
const shipped = (id: IssueId) =>
  db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', watch = 1 WHERE id = ${id}`

/** A sent mark on the page `/`, on the Issue. */
async function sent(issueId: IssueId): Promise<number> {
  const session = await store.session({
    id: 'marksession_1',
    repo: REPO,
    origin: 'https://example.com',
    pathname: '/',
    url: 'https://example.com/',
    at: T0,
  })
  const added = await store.add({
    key: markKey({ sessionId: session.id, clientAt: 1, elementPath: 'main > h1', comment: 'bigger' }),
    sessionId: session.id,
    comment: 'bigger',
    element: 'h1',
    elementPath: 'main > h1',
    fullPath: null,
    reactComponents: [],
    sourceFile: null,
    sourceLoc: null,
    boundingBox: { x: 1, y: 2, width: 3, height: 4 },
    payload: { url: 'https://example.com/?tab=log', isFixed: true },
    reopens: null,
    at: T0,
  })
  await store.send(session.id, { batch: 'batch_1', viewport: { width: 1800, height: 1200, dpr: 2 }, at: T0 })
  await store.route('batch_1', { issueId })
  return added.n
}

/** A camera that writes a file, or fails with `failure`. */
function camera(failure?: string) {
  const asked: CropRequest[] = []
  return {
    asked,
    async crop(request: CropRequest) {
      asked.push(request)
      if (failure) return err(portError('unreadable', failure))
      await Bun.write(request.out, 'png')
      return ok(undefined)
    },
  }
}

const pass = (by: ReturnType<typeof camera>, signal = new AbortController().signal) =>
  markCropsPass({ uow: composeUow(db.sql), camera: by, dir, signal })

describe('the mark-crops pass', () => {
  test('crops a sent mark before the change, and after it once its Issue closed shipped on an applied answer', async () => {
    const id = await issue()
    const n = await sent(id)
    const by = camera()
    expect(await pass(by)).toEqual(ok({ taken: 1, failed: [] }))
    expect(by.asked[0]).toMatchObject({
      mark: `mark_${n}`,
      url: 'https://example.com/?tab=log',
      selector: 'main > h1',
      box: { x: 1, y: 2, width: 3, height: 4 },
      fixed: true,
      out: join(dir, REPO, `mark_${n}-before.png`),
    })
    expect((await store.get(n))?.cropBefore).toBe(join(dir, REPO, `mark_${n}-before.png`))

    await store.dispose(n, { disposition: 'applied', note: 'bigger now', at: T0 })
    expect(await pass(by)).toEqual(ok({ taken: 0, failed: [] }))
    await shipped(id)
    await store.close(n, T0)
    expect(await pass(by)).toEqual(ok({ taken: 1, failed: [] }))
    expect((await store.get(n))?.cropAfter).toBe(join(dir, REPO, `mark_${n}-after.png`))
    expect(await pass(by)).toEqual(ok({ taken: 0, failed: [] }))
    expect(by.asked).toHaveLength(2)
  })

  test('takes no before crop once the change shipped, and no after crop of a declined mark', async () => {
    const id = await issue()
    const n = await sent(id)
    await store.dispose(n, { disposition: 'declined', note: 'no', at: T0 })
    await shipped(id)
    const by = camera()
    expect(await pass(by)).toEqual(ok({ taken: 0, failed: [] }))
    expect(by.asked).toEqual([])
  })

  test('takes no before crop while a shipped Issue is in its Watch', async () => {
    const id = await issue()
    await sent(id)
    await db.sql`UPDATE factory.issues SET state = 'watching', watch = 1 WHERE id = ${id}`
    const by = camera()
    expect(await pass(by)).toEqual(ok({ taken: 0, failed: [] }))
    expect(by.asked).toEqual([])
  })

  test('a failing crop is tried three times, then its reason stands', async () => {
    const n = await sent(await issue())
    const by = camera('open: net::ERR_CONNECTION_REFUSED')
    for (let attempt = 0; attempt < 5; attempt += 1) await pass(by)
    expect(by.asked).toHaveLength(3)
    expect((await store.get(n))?.cropBefore).toBe('crop failed: open: net::ERR_CONNECTION_REFUSED')
  })

  test('starts no crop while the server drains', async () => {
    await sent(await issue())
    const by = camera()
    expect(await pass(by, AbortSignal.abort())).toEqual(ok({ taken: 0, failed: [] }))
    expect(by.asked).toEqual([])
  })
})

describe('GET /v1/marks/:id/crops/:which', () => {
  const app = () =>
    createApp({
      tokens: TOKENS,
      health: { read: async () => ({ ok: true, reasons: [] }) as never },
      marks: marksVerbs({
        uow: composeUow(db.sql),
        clock: fixedClock(T0),
        hears: async () => ok(undefined),
        fromChat: async () => ok({ issue: 'issue_1' as IssueId, marks: [], filed: false }),
      }),
      log: () => {},
    })
  const get = (path: string, who: keyof typeof TOKENS = 'owner') =>
    app().handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${TOKENS[who]}` } }))

  test('answers the PNG, cached for good; the read token gets none', async () => {
    const n = await sent(await issue())
    await pass(camera())
    const found = await get(`/v1/marks/mark_${n}/crops/before`)
    expect(found.status).toBe(200)
    expect(found.headers.get('content-type')).toBe('image/png')
    expect(found.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(await found.text()).toBe('png')
    expect((await get(`/v1/marks/${n}/crops/before`, 'read')).status).toBe(403)
  })

  test('404 with no file, a failed crop or no mark; another name is refused', async () => {
    const n = await sent(await issue())
    await pass(camera('gone'))
    for (const path of [
      `/v1/marks/mark_${n}/crops/before`,
      `/v1/marks/mark_${n}/crops/after`,
      '/v1/marks/99/crops/after',
    ]) {
      const missing = await get(path)
      expect(missing.status).toBe(404)
      expect(await missing.json()).toMatchObject({ error: 'no crop' })
    }
    expect((await get(`/v1/marks/mark_${n}/crops/during`)).status).toBe(422)
  })
})
