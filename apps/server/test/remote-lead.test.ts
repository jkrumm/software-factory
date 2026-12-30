import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { createApp, OPENAPI_PATH } from '../src/api/app.ts'
import type { IntakeApi } from '../src/api/intake.ts'
import { unwiredIntake } from '../src/api/intake.ts'
import type { HookHandlers, SocketListener } from '../src/adapters/socket/listener.ts'
import type { CheckpointUses } from '../src/app/checkpoints-uses.ts'
import { openRemoteLeadSocket } from '../src/compose-remote-lead.ts'
import { issueId } from '../src/kernel/ids.ts'
import { err, ok } from '../src/kernel/result.ts'

const OWNER = 'owner-token-0123456789'
const ERRAND_OF_10 = 'errand_0010'

/** Owned by another Issue or none; the first two are linked to the lead's Issue 10. */
const ARTIFACTS: Record<string, { issue: string | null; links: string[]; filedBy: string }> = {
  artifact_11: { issue: issueId(11), links: [issueId(10)], filedBy: 'lead-11-1' },
  artifact_20: { issue: null, links: [issueId(10)], filedBy: 'someone' },
  artifact_30: { issue: null, links: [], filedBy: 'lead-10-1' },
}

/** Every route a lead on another machine may call, as Elysia names them. A route added to the list is added here. */
const ALLOWED = [
  'GET /health',
  'GET /v1/schema/project',
  'POST /v1/issues/:id/close',
  'POST /v1/issues/:id/defer',
  'POST /v1/issues/:id/block',
  'POST /v1/issues/:id/hand-over',
  'POST /v1/issues/:id/to-mini',
  'POST /v1/issues/:id/ask',
  'POST /v1/issues/:id/replan',
  'POST /v1/issues/:id/artifacts',
  'POST /issues/:id/ship',
  'POST /issues/:id/note',
  'GET /v1/issues/:id',
  'GET /v1/issues/:id/lead',
  'GET /v1/issues/:id/spans',
  'GET /v1/issues/:id/picture',
  'GET /issues/:id/quality',
  'POST /v1/issues/:id/requests',
  'GET /v1/issues/:id/requests/:kind',
  'GET /v1/issue-set',
  'GET /v1/decisions',
  'GET /v1/errands',
  'GET /v1/decisions/:id',
  'POST /v1/decisions/:id/take-default',
  'GET /v1/artifacts/:id',
  'GET /v1/artifacts/:id/changes',
  'POST /v1/artifacts/:id/revisions',
  'POST /v1/artifacts/:id/retire',
  'POST /v1/artifacts/:id/restore',
  'POST /v1/artifacts/:id/annotations/:annotationId/reply',
  'POST /v1/artifacts',
  'POST /v1/artifacts/:id/links',
  'GET /v1/errands/:id',
  'POST /v1/issues/:id/errands',
  'POST /v1/errands/requests',
  'POST /v1/errands/:id/done',
  'POST /v1/errands/:id/return',
  'GET /v1/marks/:id',
  'GET /v1/marks/:id/crops/:which',
  'POST /v1/marks/:id/reply',
  'GET /projects/:name',
  'GET /v1/projects/:name/plan',
  'GET /v1/chain',
  'POST /signals',
  'PUT /slots/:id',
  'DELETE /slots/:id',
  'POST /slots/:id/cost',
  'POST /slots/:id/start',
  'POST /slots/green',
  'POST /slots/answered',
  'POST /merge-windows',
  'POST /v1/relay',
]

/** The slot and merge-window routes are hidden from the OpenAPI document. */
const HIDDEN = [
  'POST /v1/issues/:id/requests',
  'GET /v1/issues/:id/requests/:kind',
  'PUT /slots/:id',
  'DELETE /slots/:id',
  'POST /slots/:id/cost',
  'POST /slots/:id/start',
  'POST /slots/green',
  'POST /slots/answered',
  'POST /merge-windows',
]

const filed: unknown[] = []
const intake: IntakeApi = {
  ...unwiredIntake,
  file: async (body) => {
    filed.push(body)
    return err({ kind: 'gone', detail: 'no database in this test' })
  },
}

const checkpoints = {
  errandIssues: async (id: string) => ok(id === ERRAND_OF_10 ? [issueId(10)] : [issueId(11)]),
  decision: async () => err({ kind: 'not_found' as const, what: 'Decision', id: 'x' }),
  artifact: async ({ artifactId }: { artifactId: string }) => {
    const known = ARTIFACTS[artifactId]
    if (!known) return err({ kind: 'gone' as const, detail: 'the database is away' })
    const filer = { session: known.filedBy }
    return ok({ artifact: { issueId: known.issue }, links: known.links, revisions: [{ filer }] })
  },
} as unknown as CheckpointUses

const app = createApp({
  tokens: { owner: OWNER },
  docs: true,
  health: { read: () => Promise.reject(new Error('unused')) },
  intake,
  checkpoints,
  openProjects: async () => [
    { name: 'mine', repo: 'mine' },
    { name: 'other', repo: 'other' },
  ],
  log: () => {},
})

const heard: string[] = []
const hooks: HookHandlers = {
  event: async (body) => {
    heard.push(body.session)
    return ok({ recorded: true, reacted: null })
  },
  stopCheck: async (session) => {
    heard.push(session)
    return err({ kind: 'gone', detail: 'unused' })
  },
}

const fetchBranch = async () => ok(undefined)
const dir = mkdtempSync(join(tmpdir(), 'rl-'))
const path = join(dir, 'a.sock')
let socket: SocketListener

beforeAll(async () => {
  const lead = { issue: issueId(10), attempt: 2, repo: 'mine' }
  socket = await openRemoteLeadSocket({ path, lead, app, hooks, fetchBranch })
})
afterAll(async () => {
  await socket.stop()
  rmSync(dir, { recursive: true, force: true })
})

const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(`http://localhost${url}`, {
    unix: path,
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return response.status
}

const Document = z.object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) })

async function routes(): Promise<string[]> {
  const response = await app.handle(
    new Request(`http://localhost${OPENAPI_PATH}`, { headers: { authorization: `Bearer ${OWNER}` } }),
  )
  const doc = Document.parse(await response.json())
  return [
    ...Object.entries(doc.paths).flatMap(([route, item]) =>
      Object.keys(item)
        .filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
        .map((method) => `${method.toUpperCase()} ${route.replace(/\{([^}]+)\}/g, ':$1')}`),
    ),
    ...HIDDEN,
  ]
}

describe('a lead on another machine', () => {
  test('the socket has mode 0600', () => {
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  test('every route outside the list answers 403, whatever token it presents', async () => {
    const all = await routes()
    expect(ALLOWED.filter((route) => !all.includes(route))).toEqual([])
    const open: string[] = []
    for (const entry of all) {
      if (ALLOWED.includes(entry)) continue
      const [method = '', route = ''] = entry.split(' ')
      const url = route.replace(/:[A-Za-z]+/g, '1')
      const status = await call(method, url, undefined, { authorization: `Bearer ${OWNER}` })
      if (status !== 403) open.push(`${entry} ${status}`)
    }
    expect(open).toEqual([])
  })

  test('it closes its own Issue and no other', async () => {
    const body = { attempt: 2, outcome: 'done', reason: 'done on master' }
    expect(await call('POST', '/v1/issues/11/close', body)).toBe(403)
    expect(await call('POST', '/v1/issues/issue_11/close', body)).toBe(403)
    // let through, to the lead verbs this app has not wired
    expect(await call('POST', '/v1/issues/10/close', body)).toBe(503)
    expect(await call('POST', '/v1/issues/10/close', { ...body, attempt: 1 })).toBe(403)
  })

  test('it asks for his hands with words only, for its own Issue', async () => {
    const request = { text: 'Approve the app in the portal', issue: '10' }
    expect(await call('POST', '/v1/errands/requests', { ...request, check: 'true' })).toBe(403)
    expect(await call('POST', '/v1/errands/requests', { ...request, command: 'true' })).toBe(403)
    expect(await call('POST', '/v1/errands/requests', { ...request, doneWhen: 'true' })).toBe(403)
    expect(await call('POST', '/v1/errands/requests', { ...request, issue: '11' })).toBe(403)
    expect(await call('POST', '/v1/errands/requests', { text: request.text })).toBe(403)
    expect(await call('POST', '/v1/errands/requests', request)).not.toBe(403)
    expect(await call('POST', '/v1/issues/10/errands', { attempt: 2, check: 'true' })).toBe(403)
  })

  test('it runs no check and syncs no project', async () => {
    expect(await call('POST', `/v1/errands/${ERRAND_OF_10}/check`)).toBe(403)
    expect(await call('POST', '/projects/sync')).toBe(403)
  })

  test('it reaches only an Errand its Issue raised or joined', async () => {
    expect(await call('GET', '/v1/errands/errand_0011')).toBe(403)
    expect(await call('GET', `/v1/errands/${ERRAND_OF_10}`)).not.toBe(403)
  })

  test('a thing that is not there is refused, a record that cannot be read is 503', async () => {
    expect(await call('GET', '/v1/decisions/decision_1')).toBe(403)
    expect(await call('GET', '/v1/artifacts/artifact_1')).toBe(503)
  })

  test('a link lets it read an artifact, never change it', async () => {
    for (const id of ['artifact_11', 'artifact_20']) {
      expect(await call('GET', `/v1/artifacts/${id}/changes`)).not.toBe(403)
      expect(await call('POST', `/v1/artifacts/${id}/retire`)).toBe(403)
      expect(await call('POST', `/v1/artifacts/${id}/revisions`, { content: 'x' })).toBe(403)
      expect(await call('POST', `/v1/artifacts/${id}/links`, { issue: '10' })).toBe(403)
    }
    // a Report an earlier attempt of its Issue wrote
    expect(await call('POST', '/v1/artifacts/artifact_30/revisions', { content: 'x' })).not.toBe(403)
  })

  test('it follows a standing word, whose id is no Errand', async () => {
    const request = { text: 'Look at the device', issue: '10', tried: 'read the logs', under: 'permission_1' }
    expect(await call('POST', '/v1/errands/requests', request)).not.toBe(403)
  })

  test('it reads its own project and chain only', async () => {
    expect(await call('GET', '/projects/other')).toBe(403)
    expect(await call('GET', '/v1/chain')).toBe(403)
    expect(await call('GET', '/v1/chain?repo=other')).toBe(403)
    expect(await call('GET', '/projects/mine')).not.toBe(403)
  })

  test('it files a signal for another public project, never for a work project', async () => {
    const signal = { from: 'agent:mine', title: 'Fix the check', text: 'what and why' }
    expect(await call('POST', '/signals', { ...signal, repo: 'work-repo-1' })).toBe(403)
    expect(await call('POST', '/signals', { ...signal, from: 'agent:work-repo-1' })).toBe(403)
    expect(await call('POST', '/signals', { ...signal, from: 'feedback:mine' })).toBe(403)
    expect(filed).toEqual([])
    expect(await call('POST', '/signals', { ...signal, repo: 'other' })).not.toBe(403)
    expect(filed).toHaveLength(1)
  })

  test('it sends no session note', async () => {
    expect(await call('POST', '/v1/sessions/lead-11-1/note', { text: 'hello' })).toBe(403)
  })

  test('hook lines and stop checks of its own session alone', async () => {
    const line = (session: string) => ({
      key: `${session}:1`,
      session,
      kind: 'turn_ended',
      at: '2026-12-30T09:00:00.000Z',
    })
    const stop = { stopHookActive: false, backgroundTasks: false }
    expect(await call('POST', '/events', line('lead-11-1'))).toBe(403)
    expect(await call('POST', '/sessions/lead-11-1/stop-check', stop)).toBe(403)
    expect(heard).toEqual([])
    expect(await call('POST', '/events', line('lead-10-2'))).toBe(200)
    expect(heard).toEqual(['lead-10-2'])
  })

  test('closing the socket removes it, and a path too long to bind is refused', async () => {
    const lead = { issue: issueId(10), attempt: 3, repo: 'mine' }
    const second = await openRemoteLeadSocket({ path: join(dir, 'b.sock'), lead, app, hooks, fetchBranch })
    await second.stop()
    expect(() => statSync(second.path)).toThrow()
    const long = join(dir, 'x'.repeat(120))
    await expect(openRemoteLeadSocket({ path: long, lead, app, hooks, fetchBranch })).rejects.toThrow('bytes')
  })
})
