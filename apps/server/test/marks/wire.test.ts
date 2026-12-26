import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { marksHandler } from '../../src/api/marks.ts'
import { marksWire, type MarksWire } from '../../src/app/marks-wire.ts'
import { composeUow } from '../../src/compose-store.ts'
import { loadMarksSettings } from '../../src/marks-settings.ts'
import { systemIds } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import fixtures from './fixtures/wire.json'

const REPO = 'software-factory'
const PAGE = fixtures.session.url
const posted = fixtures.annotation

let db: TestCluster
let uses: MarksWire
let handle: (request: Request) => Promise<Response>
/** what Send is asked: the handler's part is the body and the answer; the routing has its own tests (send.test.ts) */
const asked: unknown[] = []
const send = {
  submit: async (input: unknown) => {
    asked.push(input)
    return ok({ batch: 'batch_1', marks: 2, routed: 'issue' as const, issue: 12 })
  },
}
const drain = new AbortController()

beforeAll(async () => {
  db = await startMigratedCluster()
  uses = marksWire({ uow: composeUow(db.sql), clock: { now: () => new Date() }, ids: systemIds })
  handle = marksHandler({ uses, send, signal: drain.signal, pollMs: 10 })
})

afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  await addProject(REPO)
})

const addProject = (name: string) =>
  postgresPlanningStore(db.sql).saveProject({
    name,
    repo: `/src/${name}`,
    source: 'file',
    project: defaultProject(name),
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: new Date(),
  })

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return handle(
    new Request(`http://marks.test/marks/r/${path}`, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
    }),
  )
}

type Body = Record<string, unknown>

const answer = async (response: Promise<Response>): Promise<{ status: number; body: Body }> => {
  const got = await response
  return { status: got.status, body: (await got.json()) as Body }
}

const openSession = async (url = PAGE): Promise<string> =>
  (await answer(call('POST', `${REPO}/sessions`, { url }))).body.id as string

const addMark = async (session: string, over: object = {}): Promise<Body & { id: string }> =>
  (await answer(call('POST', `${REPO}/sessions/${session}/annotations`, { ...posted, ...over }))).body as Body & {
    id: string
  }

const numberOf = (id: string): number => Number(id.replace('mark_', ''))

/** Sends the session's drafts and closes one with an answer, as the send and reply rows will. */
async function close(session: string, id: string, disposition: 'applied' | 'declined'): Promise<void> {
  const store = postgresMarkStore(db.sql)
  await store.send(session, { batch: 'batch_1', viewport: { width: 1280, height: 800, dpr: 1 }, at: new Date() })
  await store.dispose(numberOf(id), { disposition, note: 'the button is calmer', at: new Date() })
  await store.close(numberOf(id), new Date())
}

interface Reader {
  read(): Promise<{ value?: Uint8Array; done: boolean }>
  cancel(): Promise<void>
}

function readerOf(response: Response): Reader {
  if (!response.body) throw new Error('the answer has no stream')
  return response.body.getReader()
}

/** The stream's text until it holds `part`. */
async function readUntil(reader: Reader, part: string): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes(part)) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`the stream ended before ${part}: ${text}`)
    text += decoder.decode(value)
  }
  return text
}

const eventsOf = async (session: string, headers: Record<string, string> = {}) => {
  const response = await call('GET', `${REPO}/sessions/${session}/events`, undefined, headers)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  const reader = readerOf(response)
  await readUntil(reader, ': connected\nid: ')
  return reader
}

const dataOf = (frame: string): { sequence: number; payload: { id: string } } =>
  JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? 'null')

describe('the paths', () => {
  test('the port defaults to 7796 and FACTORY_MARKS_PORT overrides it', () => {
    expect(loadMarksSettings({})).toEqual({ port: 7796 })
    expect(loadMarksSettings({ FACTORY_MARKS_PORT: '9001' })).toEqual({ port: 9001 })
    expect(() => loadMarksSettings({ FACTORY_MARKS_PORT: 'abc' })).toThrow(/FACTORY_MARKS_PORT/)
  })

  test('health answers for a factory project, and every path of another repo is unknown', async () => {
    expect(await answer(call('GET', `${REPO}/health`))).toEqual({ status: 200, body: { status: 'ok' } })
    for (const [method, path] of [
      ['GET', 'nope/health'],
      ['POST', 'nope/sessions'],
      ['GET', 'nope/sessions/x/events'],
      ['GET', 'nope/elsewhere'],
    ] as const) {
      expect(await answer(call(method, path))).toEqual({ status: 404, body: { error: 'unknown repo' } })
    }
  })

  test('another path is not found, another method not allowed, and no answer allows another origin', async () => {
    expect(await answer(call('GET', `${REPO}/pending`))).toEqual({ status: 404, body: { error: 'not found' } })
    expect((await handle(new Request('http://marks.test/health'))).status).toBe(404)
    const wrong = await call('POST', `${REPO}/health`)
    expect(wrong.status).toBe(405)
    expect(wrong.headers.get('allow')).toBe('GET')
    const read = await call('GET', `${REPO}/health`, undefined, { origin: 'https://example.com' })
    expect(read.headers.get('access-control-allow-origin')).toBeNull()
  })

  test('a write that is not JSON, too large or missing a required key is refused', async () => {
    const session = await openSession()
    const path = `${REPO}/sessions/${session}/annotations`
    const form = handle(
      new Request(`http://marks.test/marks/r/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify(posted),
      }),
    )
    expect((await answer(form)).status).toBe(415)
    expect((await answer(call('POST', path, { ...posted, nearbyText: 'x'.repeat(256 * 1024) }))).status).toBe(413)
    expect((await answer(call('POST', path, '{'))).body).toEqual({ error: 'the body is not JSON' })
    for (const key of ['comment', 'element', 'elementPath'] as const) {
      const refused = await answer(call('POST', path, { ...posted, [key]: undefined }))
      expect(refused.status).toBe(400)
      expect(refused.body.error).toStartWith(`${key}:`)
    }
    expect((await answer(call('POST', `${REPO}/sessions`, { url: 'not a url' }))).status).toBe(400)
  })
})

describe('a page’s session and its marks', () => {
  test('two POST sessions for one page return one id, both 201', async () => {
    const first = await answer(call('POST', `${REPO}/sessions`, fixtures.session))
    // the toolbar's reconnect posts the page without its query
    const again = await answer(call('POST', `${REPO}/sessions`, { url: 'http://127.0.0.1:5173/' }))
    expect([first.status, again.status]).toEqual([201, 201])
    expect(again.body).toEqual(first.body)
    expect(first.body).toMatchObject({ url: PAGE, status: 'active' })
  })

  test('two identical POST annotations return one id, and the session lists it as posted', async () => {
    const session = await openSession()
    const first = await answer(call('POST', `${REPO}/sessions/${session}/annotations`, posted))
    const again = await answer(call('POST', `${REPO}/sessions/${session}/annotations`, posted))
    expect([first.status, again.status]).toEqual([201, 201])
    expect(again.body.id).toBe(first.body.id)
    const { id: _clientId, ...kept } = posted
    expect(first.body).toMatchObject({ ...kept, id: 'mark_1', sessionId: session, status: 'pending' })
    const read = await answer(call('GET', `${REPO}/sessions/${session}`))
    expect(read.status).toBe(200)
    expect(read.body.annotations).toEqual([first.body])
    expect(await postgresMarkStore(db.sql).get(1)).toMatchObject({
      reactComponents: ['App', 'Dashboard', 'StatCard'],
      sourceFile: 'apps/web/src/StatCard.jsx',
      sourceLoc: '7:30',
      boundingBox: posted.boundingBox,
    })
  })

  test('text the database cannot hold is stored without the broken characters', async () => {
    const session = await openSession()
    const mark = await addMark(session, { nearbyText: 'cut \ud83d', comment: 'a\u0000b' })
    expect(mark).toMatchObject({ nearbyText: 'cut \ufffd', comment: 'ab' })
  })

  test('GET sessions/:id is 404 only for an id never stored under this repo', async () => {
    expect((await answer(call('GET', `${REPO}/sessions/marksession_9`))).status).toBe(404)
    expect((await answer(call('GET', `${REPO}/sessions/marksession_9/events`))).status).toBe(404)
    expect((await answer(call('POST', `${REPO}/sessions/marksession_9/annotations`, posted))).status).toBe(404)
    const session = await openSession()
    expect((await answer(call('GET', `${REPO}/sessions/${session}`))).status).toBe(200)
  })

  test('PATCH changes a draft, and the re-posted edit is the same mark; a sent mark keeps its words', async () => {
    const session = await openSession()
    const mark = await addMark(session)
    const edited = await answer(call('PATCH', `${REPO}/annotations/${mark.id}`, fixtures.comment))
    expect(edited.status).toBe(200)
    expect(edited.body).toMatchObject({ id: mark.id, ...fixtures.comment })
    expect((await addMark(session, fixtures.comment)).id).toBe(mark.id)

    await postgresMarkStore(db.sql).send(session, {
      batch: 'batch_1',
      viewport: { width: 1280, height: 800, dpr: 1 },
      at: new Date(),
    })
    const late = await answer(call('PATCH', `${REPO}/annotations/${mark.id}`, { comment: 'too late' }))
    expect(late).toMatchObject({ status: 200, body: fixtures.comment })
    expect(await answer(call('DELETE', `${REPO}/annotations/${mark.id}`))).toEqual({
      status: 200,
      body: { deleted: false, annotationId: mark.id },
    })
  })

  test('DELETE of a draft answers deleted, and an id that is no mark of this repo is not found', async () => {
    const session = await openSession()
    const mark = await addMark(session)
    await addProject('other')
    expect((await answer(call('DELETE', `other/annotations/${mark.id}`))).status).toBe(404)
    expect(await answer(call('DELETE', `${REPO}/annotations/${mark.id}`))).toEqual({
      status: 200,
      body: { deleted: true, annotationId: mark.id },
    })
    for (const id of [mark.id, '1797681707006999999999', 'mxud9x85-ivwf87']) {
      expect((await answer(call('DELETE', `${REPO}/annotations/${id}`))).status).toBe(404)
    }
  })
})

describe('the answers and the stream', () => {
  test('the frame for a closed applied mark has status resolved, and the answers list holds it', async () => {
    const session = await openSession()
    const mark = await addMark(session)
    // written before the stream opened: not sent again
    const reader = await eventsOf(session)
    await close(session, mark.id, 'applied')
    const frame = await readUntil(reader, '"status":"resolved"')
    expect(frame).toContain('event: annotation.updated\nid: ')
    const data = dataOf(frame.slice(frame.lastIndexOf('event:')))
    expect(data).toMatchObject({ type: 'annotation.updated', sessionId: session, payload: { id: mark.id } })
    expect(frame).toContain(`id: ${data.sequence}\n`)
    await reader.cancel()

    const answers = await answer(call('GET', `${REPO}/answers?path=/`))
    expect(answers.status).toBe(200)
    expect(answers.body.answers).toEqual([
      {
        id: mark.id,
        comment: posted.comment,
        disposition: 'applied',
        note: 'the button is calmer',
        issue: null,
        closedAt: expect.any(String),
      },
    ])
    expect((await answer(call('GET', `${REPO}/answers?path=/elsewhere`))).body).toEqual({ answers: [] })
    expect((await answer(call('GET', `${REPO}/sessions/${session}`))).body.annotations).toEqual([])
  })

  test('Last-Event-ID replays what was written after it, and the drain ends the stream', async () => {
    const session = await openSession()
    const mark = await addMark(session)
    await close(session, mark.id, 'declined')
    const reader = await eventsOf(session, { 'last-event-id': '0' })
    expect(dataOf(await readUntil(reader, '"status":"dismissed"')).payload.id).toBe(mark.id)

    const ended = marksHandler({ uses, send, signal: AbortSignal.abort() })
    const response = await ended(new Request(`http://marks.test/marks/r/${REPO}/sessions/${session}/events`))
    // the cursor comes with the first frame, so a reconnect misses nothing written in between
    expect(await response.text()).toMatch(/^: connected\nid: [1-9][0-9]*\n\n$/)
    await reader.cancel()
  })

  test('a quiet stream pings', async () => {
    const session = await openSession()
    const pinging = marksHandler({ uses, send, signal: drain.signal, pollMs: 5, pingMs: 1 })
    const response = await pinging(new Request(`http://marks.test/marks/r/${REPO}/sessions/${session}/events`))
    const reader = readerOf(response)
    await readUntil(reader, ': ping\n\n')
    await reader.cancel()
  })
})

describe('Send', () => {
  const body = {
    url: PAGE,
    output: '# notes',
    annotations: [],
    viewport: { width: 1800, height: 1200, dpr: 2 },
    userAgent: 'test',
  }

  test('POST submit passes the page and the viewport to Send and answers what it answers', async () => {
    asked.length = 0
    const sent = await answer(call('POST', `${REPO}/submit`, body))
    expect(sent).toEqual({ status: 200, body: { batch: 'batch_1', marks: 2, routed: 'issue', issue: 12 } })
    expect(asked).toEqual([
      {
        repo: REPO,
        url: PAGE,
        origin: new URL(PAGE).origin,
        pathname: new URL(PAGE).pathname,
        viewport: body.viewport,
        author: 'host',
      },
    ])
  })

  test('a body with no viewport, a url that is no URL, or not JSON is refused', async () => {
    expect((await answer(call('POST', `${REPO}/submit`, { url: PAGE }))).status).toBe(400)
    expect((await answer(call('POST', `${REPO}/submit`, { ...body, url: 'nope' }))).status).toBe(400)
    expect((await answer(call('POST', `${REPO}/submit`, 'x', { 'content-type': 'text/plain' }))).status).toBe(415)
    expect((await answer(call('GET', `${REPO}/submit`))).status).toBe(405)
  })
})

describe('a mark that reopens another', () => {
  test('a mark on the element of one closed lately stores it as the mark it reopens', async () => {
    const session = await openSession()
    const old = await addMark(session)
    await close(session, old.id, 'declined')
    const again = await addMark(session, { comment: 'still not calm enough' })
    const [row] = await db.sql`SELECT reopens FROM factory.marks WHERE n = ${numberOf(again.id)}`
    expect(Number(row.reopens)).toBe(numberOf(old.id))
    const other = await addMark(session, { comment: 'another element', elementPath: 'main > aside' })
    const [none] = await db.sql`SELECT reopens FROM factory.marks WHERE n = ${numberOf(other.id)}`
    expect(none.reopens).toBeNull()
  })
})
