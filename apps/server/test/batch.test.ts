import { expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { batchRoutes, type BatchTransport } from '../src/api/batch.ts'

const app = () => {
  const transport: BatchTransport = {}
  const made = new Elysia()
    .get('/v1/one', ({ request }) => Response.json({ token: request.headers.get('authorization') }))
    .get('/v1/refused', () => Response.json({ error: 'no', code: 'forbidden' }, { status: 403 }))
    .get('/v1/text', () => new Response('plain'))
    .use(batchRoutes(transport))
  transport.handle = (request) => made.handle(request)
  return made
}

const ask = (query: string) =>
  app().handle(new Request(`http://factory/v1/batch?${query}`, { headers: { authorization: 'Bearer t' } }))

test('each read answers with its own status and body, under the caller own headers', async () => {
  const response = await ask('read=%2Fv1%2Fone&read=%2Fv1%2Frefused&read=%2Fv1%2Ftext')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    answers: [
      { status: 200, body: { token: 'Bearer t' } },
      { status: 403, body: { error: 'no', code: 'forbidden' } },
      { status: 200, body: 'plain' },
    ],
  })
})

test('nothing but a read of /v1 is taken: no other path, no stream, no batch in a batch', async () => {
  for (const read of [
    '/health',
    '/v1/stream',
    '/v1/batch?read=%2Fv1%2Fone',
    '/v1/../health',
    'http://elsewhere/v1/one',
  ])
    expect((await ask(`read=${encodeURIComponent(read)}`)).status).toBe(400)
  expect((await ask('')).status).toBe(400)
})
