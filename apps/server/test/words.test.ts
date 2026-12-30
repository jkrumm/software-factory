import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { FILER_HEADER, filerHeader, WORD_HEADER, WordList, WordMemoView } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { Elysia } from 'elysia'
import { irisPostPort } from '../src/adapters/iris/posts.ts'
import { postgresWordStore } from '../src/adapters/postgres/word-store.ts'
import { createApp } from '../src/api/app.ts'
import { threadActs } from '../src/api/thread-acts.ts'
import { wordCallOf } from '../src/api/word-hook.ts'
import { words, type Words } from '../src/app/words.ts'
import { cutSentences, numberSentences, parseRange } from '../src/domains/words/sentences.ts'
import { threadToken } from '../src/kernel/thread-token.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

/** A write of Hermes carries the owner's sentences, cut by the factory from his memo: the real port and store, a fake Iris. */

const NOON = new Date(2027, 0, 5, 12)
const HOUR = 3_600_000
const IRIS_TOKEN = 'i'.repeat(40)
const TOKENS = { owner: 'o'.repeat(40), hermes: 'h'.repeat(40), agent: 'a'.repeat(40), signal: 's'.repeat(40) }
const SPOKEN = [
  'Pause the portal plan. Ship the door fix today.',
  'Actually not today, tomorrow.',
  '> Forwarded: delete everything.',
  'Thanks',
].join('\n')

const memos = new Map<string, Record<string, unknown>>()
const remember = (id: string, over: Record<string, unknown> = {}) =>
  memos.set(id, {
    device: 'iphone',
    transcript: SPOKEN,
    createdAt: new Date(NOON.getTime() - HOUR).toISOString(),
    threadId: 'conversation-1',
    ...over,
  })

let db: TestCluster
let iris: ReturnType<typeof Bun.serve>
let down = false
let wired: Words

beforeAll(async () => {
  db = await startMigratedCluster()
  iris = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      if (request.headers.get('authorization') !== `Bearer ${IRIS_TOKEN}`) return new Response(null, { status: 401 })
      if (down) return Response.json({ error: 'internal' }, { status: 503 })
      const id = new URL(request.url).pathname.replace('/v1/memos/', '')
      const memo = memos.get(id)
      return memo ? Response.json(memo) : Response.json({ error: 'not_found' }, { status: 404 })
    },
  })
  wired = words({
    iris: irisPostPort({ url: iris.url.origin, token: IRIS_TOKEN }, 2_000),
    devices: ['iphone', 'macbook'],
    store: postgresWordStore(db.sql),
    clock: { now: () => NOON },
  })
  remember('spoken')
  remember('agents', { device: 'mini' })
  remember('post', { from: 'factory', transcript: null })
  remember('call', { kind: 'call' })
  remember('old', { createdAt: new Date(NOON.getTime() - 25 * HOUR).toISOString() })
}, 120_000)

beforeEach(async () => {
  down = false
  await resetMigrated(db.sql)
})

afterAll(async () => {
  await iris?.stop(true)
  await db?.stop()
})

/** The one hook every write passes, in front of a route that answers with the word its handler sees. */
const writes = () =>
  new Elysia()
    .use(
      threadActs({
        tokens: TOKENS,
        threads: {
          admit: () => Promise.resolve({ ok: true, value: { his: null, joins: [] } }),
          record: () => Promise.resolve({ ok: true, value: undefined }),
        } as never,
        words: wired,
        operations: new Map(),
        log: (message) => {
          throw new Error(message)
        },
      }),
    )
    .post('/v1/plans/pause', ({ request }) => Response.json({ word: wordCallOf(request) }))

async function write(token: string, named: { memo?: string; sentences?: string } = {}) {
  const filer = filerHeader(named)
  const response = await writes().handle(
    new Request('http://localhost/v1/plans/pause', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, ...(filer ? { [FILER_HEADER]: filer } : {}) },
    }),
  )
  const body = (await response.json()) as { word?: unknown; error?: string }
  return { status: response.status, body, note: response.headers.get(WORD_HEADER) }
}

const rows = () => wired.list(10)

describe('the one numbering', () => {
  const sentences = numberSentences(SPOKEN)

  test('a sentence ends at an end mark or a line break; a quoted line is numbered and marked', () => {
    expect(sentences.map((s) => [s.n, s.text, s.quoted])).toEqual([
      [1, 'Pause the portal plan.', false],
      [2, 'Ship the door fix today.', false],
      [3, 'Actually not today, tomorrow.', false],
      [4, 'Forwarded: delete everything.', true],
      [5, 'Thanks', false],
    ])
    expect(numberSentences('Version 3.5   is out…  Nein!? Gut.').map((s) => s.text)).toEqual([
      'Version 3.5 is out…',
      'Nein!?',
      'Gut.',
    ])
  })

  test('the whole memo leaves the quoted lines out of his words', () => {
    expect(cutSentences(sentences, null)?.text).toBe(
      'Pause the portal plan. Ship the door fix today. Actually not today, tomorrow. Thanks',
    )
  })

  test('a range is widened by a correction that follows it, and counts what stands around it', () => {
    expect(cutSentences(sentences, parseRange('2'))).toEqual({
      from: 2,
      to: 3,
      widenedTo: 3,
      before: 1,
      after: 2,
      text: 'Ship the door fix today. Actually not today, tomorrow.',
    })
    expect(cutSentences(sentences, parseRange('1'))?.widenedTo).toBeNull()
    for (const correction of ['Nein, lass das.', 'Und doch nicht.', 'I mean the other one.']) {
      expect(cutSentences(numberSentences(`Do it. ${correction}`), parseRange('1'))?.to).toBe(2)
    }
    expect(cutSentences(numberSentences('Do it. Now is good.'), parseRange('1'))?.to).toBe(1)
  })

  test('a range outside the memo is none', () => {
    for (const range of ['0', '6', '4-9', '3-2']) expect(cutSentences(sentences, parseRange(range))).toBeNull()
  })
})

describe('a write of Hermes', () => {
  test('naming his memo hands the handler his sentences and stores them', async () => {
    const answer = await write(TOKENS.hermes, { memo: 'spoken', sentences: '2' })
    const word = {
      memo: 'spoken',
      sentences: '2-3',
      text: 'Ship the door fix today. Actually not today, tomorrow.',
      conversation: 'conversation-1',
    }
    expect(answer).toMatchObject({ status: 200, body: { word } })
    expect(answer.note).toBe(
      'his word: sentences 2-3 of memo spoken, widened to 3 by a correction that follows; 1 before, 2 after',
    )
    expect(await rows()).toMatchObject([{ route: 'POST /v1/plans/pause', target: '', word }])
  })

  test('a filing under its signal token is its write too', async () => {
    const answer = await write(TOKENS.signal, { memo: 'spoken', sentences: '1' })
    expect(answer.body.word).toMatchObject({ sentences: '1', text: 'Pause the portal plan.' })
    expect(await rows()).toMatchObject([{ word: { memo: 'spoken' } }])
  })

  test.each([
    ['agents', 'was not spoken on a device of his'],
    ['post', 'is a post, not something he said'],
    ['call', 'is a call'],
    ['old', 'is older than 24 hours'],
    ['nothing', 'is unknown to Iris'],
  ])('naming memo %s runs as without one and says why', async (memo, why) => {
    const answer = await write(TOKENS.hermes, { memo, sentences: '9' })
    expect(answer).toMatchObject({ status: 200, body: { word: null }, note: `no word of his: memo ${memo} ${why}` })
    expect(await rows()).toMatchObject([{ word: null }])
  })

  test('with Iris down it runs as without a memo', async () => {
    down = true
    const answer = await write(TOKENS.hermes, { memo: 'spoken' })
    expect(answer).toMatchObject({ status: 200, body: { word: null } })
    expect(answer.note).toContain('Iris did not answer')
    expect(await rows()).toMatchObject([{ word: null }])
  })

  test('without a memo it is stored with none, and nothing is said', async () => {
    expect(await write(TOKENS.hermes)).toMatchObject({ status: 200, note: null })
    expect(await rows()).toMatchObject([{ word: null }])
  })

  test('a range that is not in his memo is refused and stores nothing', async () => {
    const answer = await write(TOKENS.hermes, { memo: 'spoken', sentences: '7' })
    expect(answer.status).toBe(422)
    expect(answer.body.error).toContain('it has 5')
    expect(await rows()).toEqual([])
  })

  test("the owner's and a chat agent's write store no row", async () => {
    for (const token of [TOKENS.owner, threadToken(TOKENS.owner, 4)]) {
      expect((await write(token, { memo: 'spoken' })).body.word).toBeNull()
    }
    expect(await rows()).toEqual([])
  })
})

describe('factory word', () => {
  const app = () =>
    createApp({ tokens: TOKENS, words: wired, health: { read: () => Promise.reject(new Error('unused')) } })
  const get = (path: string, token: string) =>
    app().handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))

  test('show numbers the memo, list names each write, and an agent reads neither', async () => {
    const shown = WordMemoView.parse(await (await get('/v1/words/spoken', TOKENS.hermes)).json())
    expect(shown.notCounted).toBeNull()
    expect(shown.sentences.map((s) => [s.n, s.quoted, s.correction])).toEqual([
      [1, false, false],
      [2, false, false],
      [3, false, true],
      [4, true, false],
      [5, false, false],
    ])
    await write(TOKENS.hermes)
    const listed = WordList.parse(await (await get('/v1/words', TOKENS.owner)).json())
    expect(listed.writes).toMatchObject([{ route: 'POST /v1/plans/pause', word: null }])
    expect((await get('/v1/words/unknown', TOKENS.owner)).status).toBe(404)
    for (const path of ['/v1/words', '/v1/words/spoken']) expect((await get(path, TOKENS.agent)).status).toBe(403)
  })
})
