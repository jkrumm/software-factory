import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { ReadIssueDetail } from '@software-factory/contract'
import type { Io } from '../src/operation.ts'
import { run } from '../src/run.ts'

// A recorded `issue show` answer (the live server, 6 Dec 2026).
// The recording is older than `short`.
const recorded = JSON.parse(
  readFileSync(new URL('./fixtures/issue-show/queued-5248.json', import.meta.url), 'utf8'),
) as { title: string }
const issue = ReadIssueDetail.parse({ short: recorded.title, ...recorded })
const said = { words: 'Reading the code.', at: '2026-12-06T10:00:00.000Z' }
const requests: string[] = []
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requests.push(`${url.pathname}${url.search}`)
      if (url.pathname === '/v1/issues/5248') return Response.json(issue)
      if (url.pathname.startsWith('/v1/issues/'))
        return Response.json({ error: 'no Issue issue_9', code: 'not_found' }, { status: 404 })
      const ids = url.searchParams.get('ids')?.split(',') ?? []
      return Response.json({
        at: said.at,
        issues: ids.map((id) =>
          id === 'issue_9' ? { id, issue: null, said: null } : { id, issue: { ...issue, ref: id }, said },
        ),
      })
    },
  })
})

afterAll(async () => {
  await server.stop(true)
})

const factory = (...argv: string[]) => factoryAt(server.url.href, ...argv)

async function factoryAt(url: string, ...argv: string[]) {
  requests.length = 0
  const out: string[] = []
  const err: string[] = []
  const io: Io = {
    // no deploy of this host stretches a wait: the data directory holds no lock
    env: { FACTORY_URL: url, FACTORY_TOKEN: 'owner-t', FACTORY_DATA_DIR: '/tmp/factory-issue-show-none' },
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
    stdin: () => Promise.resolve(''),
    readFile: () => Promise.resolve(''),
  }
  const code = await run(argv, io)
  return { code, out: out.join(''), err: err.join('') }
}

describe('issue show of several Issues', () => {
  test('three ids make one request, as words or comma-separated', async () => {
    for (const ids of [['1', 'issue_2', '3'], ['1,2,3']]) {
      const { code, out } = await factory('issue', 'show', ...ids, '--format', 'json')
      expect(code).toBe(0)
      expect(requests).toEqual(['/v1/issue-set?ids=issue_1%2Cissue_2%2Cissue_3'])
      expect(JSON.parse(out).issues).toHaveLength(3)
    }
  })

  test('several as JSON that waited out a restart say nothing of the wait', async () => {
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
    const port = probe.port ?? 0
    await probe.stop(true)
    const call = factoryAt(`http://127.0.0.1:${port}`, 'issue', 'show', '1', '2', '--format', 'json')
    await Bun.sleep(900)
    const late = Bun.serve({
      hostname: '127.0.0.1',
      port,
      fetch: () => Response.json({ at: said.at, issues: [{ id: 'issue_1', issue, said }] }),
    })
    try {
      expect(await call).toMatchObject({ code: 0, err: '' })
    } finally {
      await late.stop(true)
    }
  })

  test('one id as JSON keeps the call and the shape of the single read', async () => {
    const { code, out } = await factory('issue', 'show', '5248', '--format', 'json')
    expect(code).toBe(0)
    expect(requests).toEqual(['/v1/issues/5248'])
    expect(ReadIssueDetail.parse(JSON.parse(out))).toEqual(issue)
  })

  test('plain of an Issue with a running lead has a said line, and one that is none says so', async () => {
    const one = await factory('issue', 'show', '5248', '--format', 'plain')
    expect(one.out).toMatch(/^said:\tReading the code\. \(.+\)$/m)
    const two = await factory('issue', 'show', '5248', '9', '--format', 'plain')
    expect(two.code).toBe(0)
    expect(two.out).toContain('\n\nissue_9: not found')
  })

  test('exit 4 only when none was found; a single missing id keeps the single read error', async () => {
    const both = await factory('issue', 'show', '9', '9', '--format', 'plain')
    expect(both.code).toBe(4)
    expect(both.out).toContain('issue_9: not found')
    const single = await factory('issue', 'show', '9', '--format', 'plain')
    expect(single.code).toBe(4)
    expect(single.out).toBe('')
    expect(single.err).toContain('no Issue issue_9')
  })
})
