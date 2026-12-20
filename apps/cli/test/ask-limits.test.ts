import { afterAll, beforeAll, expect, test } from 'bun:test'
import { run } from '../src/run.ts'

let server: ReturnType<typeof Bun.serve>
let requests = 0

beforeAll(() => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      requests++
      return Response.json({ decision: null, yours: true, say: 'yours' })
    },
  })
})

afterAll(async () => {
  await server.stop(true)
})

const option = (label: string, leadsTo = 'it is built') => ({ label, leadsTo, cost: 'one commit', reversible: true })

const body = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    attempt: 1,
    class: 'direction',
    whyYours: 'No direction is stated.',
    question: 'Which one?',
    recommendation: 'A',
    checked: 'a'.repeat(160),
    options: [option('A'), option('B')],
    ...over,
  })

async function ask(json: string) {
  let out = ''
  let err = ''
  const code = await run(['issue', 'ask', '8697', '--body', json], {
    env: { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'agent-t' },
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(''),
    readFile: (path: string) => Bun.file(path).text(),
  })
  return { code, out, err }
}

test('a checked line over 160 characters exits 2 with a fix that names it, and sends nothing', async () => {
  requests = 0
  const result = await ask(body({ checked: 'a'.repeat(356) }))
  const error = JSON.parse(result.err).error
  expect(result.code).toBe(2)
  expect(requests).toBe(0)
  expect(error.message).toContain('checked line 1 (356 characters: at most 160)')
  expect(error.fix).toBe('factory issue ask 8697 --schema # cut checked line 1 to at most 160 characters')
})

test('the same body cut to 160 characters is sent', async () => {
  requests = 0
  const result = await ask(body())
  expect(result.code).toBe(0)
  expect(requests).toBe(1)
})

test('every over-long field is named at once, the first in the fix', async () => {
  requests = 0
  const result = await ask(body({ checked: 'a\nb\nc\nd', options: [option('A', 'x'.repeat(246)), option('B')] }))
  const error = JSON.parse(result.err).error
  expect(requests).toBe(0)
  expect(error.message).toContain('checked (4 lines: at most 3)')
  expect(error.message).toContain('options[0].leadsTo (246 characters: at most 160)')
  expect(error.fix).toBe('factory issue ask 8697 --schema # cut checked to at most 3 lines')
})

test('a checked line is counted as written, as the server counts it', async () => {
  requests = 0
  const result = await ask(body({ checked: `${'a'.repeat(159)}  \nsecond` }))
  expect(requests).toBe(0)
  expect(JSON.parse(result.err).error.message).toContain('checked line 1 (161 characters: at most 160)')
})

test("another verb's refusal keeps its field name", async () => {
  let err = ''
  const code = await run(['issue', 'new', '--repo', 'software-factory', '--title', 't', '--not-before', '2026-13-45'], {
    env: { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'owner-t' },
    out: () => {},
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(''),
    readFile: (path: string) => Bun.file(path).text(),
  })
  expect(code).toBe(2)
  expect(JSON.parse(err).error.message).toContain('notBefore: ')
})

test('more than four options is refused with the count to cut to', async () => {
  requests = 0
  const result = await ask(body({ options: ['A', 'B', 'C', 'D', 'E'].map((label) => option(label)) }))
  expect(requests).toBe(0)
  expect(JSON.parse(result.err).error.fix).toBe('factory issue ask 8697 --schema # cut options to at most 4 options')
})
