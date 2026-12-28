import { afterAll, beforeAll, expect, test } from 'bun:test'
import { run } from '../src/run.ts'

let server: ReturnType<typeof Bun.serve>
let requests = 0
let sent = ''

beforeAll(() => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (req) => {
      requests++
      sent = await req.text()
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

test('a checked line of 200 characters is wrapped into lines of at most 160 and filed', async () => {
  requests = 0
  const line = Array.from({ length: 40 }, () => 'word').join(' ')
  expect(line.length).toBe(199)
  const result = await ask(body({ checked: line }))
  expect(result.code).toBe(0)
  expect(requests).toBe(1)
  const checked = (JSON.parse(sent) as { checked: string }).checked.split('\n')
  expect(checked.length).toBe(2)
  for (const part of checked) expect(part.length).toBeLessThanOrEqual(160)
  expect(checked.join(' ')).toBe(line)
})

test('a checked line that wraps past three lines is refused by its count', async () => {
  requests = 0
  const checked = Array.from({ length: 4 }, () => 'x'.repeat(100)).join(' ')
  const result = await ask(body({ checked }))
  const error = JSON.parse(result.err).error
  expect(result.code).toBe(2)
  expect(requests).toBe(0)
  expect(error.message).toContain('checked (4 lines: at most 3)')
  expect(error.fix).toBe('factory issue ask 8697 --schema # cut checked to at most 3 lines')
})

test('a single word over 160 characters is not cut: its line is refused', async () => {
  requests = 0
  const result = await ask(body({ checked: 'a'.repeat(170) }))
  const error = JSON.parse(result.err).error
  expect(result.code).toBe(2)
  expect(requests).toBe(0)
  expect(error.message).toContain('checked line 1 (170 characters: at most 160)')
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

test('a checked line that fits is sent as written', async () => {
  requests = 0
  const fits = `${'a'.repeat(158)}  \nsecond`
  expect(fits.split('\n')[0]?.length).toBe(160)
  const result = await ask(body({ checked: fits }))
  expect(result.code).toBe(0)
  expect((JSON.parse(sent) as { checked: string }).checked).toBe(fits)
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
