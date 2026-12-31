import { expect, test } from 'bun:test'
import { createApp } from '../../src/api/app.ts'
import { type ReadApi } from '../../src/read/reader.ts'

const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}

/** a reader whose `issues` answers after a pause and counts its runs: only `issues` is called by the route under test */
const newApp = () => {
  const runs: { redact: boolean; limit: number | undefined }[] = []
  const read = {
    issues: async ({ redact, limit }: { redact: boolean; limit?: number }) => {
      runs.push({ redact, limit })
      await Bun.sleep(30)
      return { issues: [], total: 0, omitted: 0 }
    },
  } as unknown as ReadApi
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    read,
  })
  const get = async (query: string, options: { poll?: boolean; token?: string } = {}) => {
    const headers: Record<string, string> = { authorization: `Bearer ${options.token ?? TOKENS.owner}` }
    if (options.poll) headers['x-factory-poll'] = '1'
    const response = await app.handle(new Request(`http://localhost/v1/issues${query}`, { headers }))
    expect(response.status).toBe(200)
    return response
  }
  return { app, runs, get }
}

test('GET /v1/issues: identical concurrent asks share one run, different asks do not', async () => {
  const { runs, get } = newApp()
  await Promise.all(Array.from({ length: 20 }, () => get('?state=open&limit=40')))
  expect(runs).toHaveLength(1)
  await Promise.all([
    get('?state=open&limit=40'),
    get('?state=open&limit=41'),
    get('?state=open&limit=40', { token: TOKENS.read }),
  ])
  expect(runs.map((run) => [run.redact, run.limit])).toEqual([
    [false, 40],
    [false, 40],
    [false, 41],
    [true, 40],
  ])
})

test('GET /v1/issues: a poll is served the finished answer, a CLI read is always fresh', async () => {
  const { runs, get } = newApp()
  await get('?limit=500', { poll: true })
  await get('?limit=500', { poll: true })
  expect(runs).toHaveLength(1)
  await get('?limit=500')
  await get('?limit=500')
  expect(runs).toHaveLength(3)
})

test('GET /v1/issues: a write of the owner ends the kept answer of a poll', async () => {
  const { app, runs, get } = newApp()
  await get('?limit=500', { poll: true })
  await app.handle(
    new Request('http://localhost/v1/decisions/decision_probe/take-default', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKENS.owner}`, 'content-type': 'application/json' },
      body: '{}',
    }),
  )
  await get('?limit=500', { poll: true })
  expect(runs).toHaveLength(2)
})
