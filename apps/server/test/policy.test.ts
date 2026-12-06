import { describe, expect, test } from 'bun:test'
import * as z from 'zod'
import { projectJsonSchema } from '@software-factory/contract/project'
import { createApp, OPENAPI_PATH } from '../src/api/app.ts'
import { auth, resolveCaller } from '../src/api/auth.ts'
import { type Caller, POLICY, ruleFor } from '../src/api/policy.ts'

const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  signal: 'signal-token-0123456789',
  orchestrator: 'orchestrator-token-0123456789',
  read: 'read-token-0123456789',
}
const app = createApp({
  tokens: TOKENS,
  docs: true,
  health: { read: () => Promise.reject(new Error('unused')) },
  log: () => {},
})

const Document = z.object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) })
const METHODS = ['get', 'post', 'put', 'patch', 'delete']

/** Every (METHOD, Elysia route) of the document. The slot routes are hidden from it and added by hand. */
async function routes(): Promise<{ method: string; route: string }[]> {
  const response = await app.handle(new Request(`http://localhost${OPENAPI_PATH}`))
  const doc = Document.parse(await response.json())
  const found = Object.entries(doc.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((method) => METHODS.includes(method))
      .map((method) => ({ method: method.toUpperCase(), route: path.replace(/\{([^}]+)\}/g, ':$1') })),
  )
  return [
    ...found,
    { method: 'PUT', route: '/slots/:id' },
    { method: 'DELETE', route: '/slots/:id' },
    { method: 'POST', route: '/slots/:id/cost' },
    { method: 'POST', route: '/merge-windows' },
  ]
}

const PERSON_ROUTES = [
  ['POST', '/v1/artifacts/:id/annotations'],
  ['PATCH', '/v1/artifacts/:id/annotations/:annotationId'],
  ['DELETE', '/v1/artifacts/:id/annotations/:annotationId'],
  ['POST', '/v1/artifacts/:id/read'],
  ['POST', '/v1/artifact-collections/:id/read'],
  ['POST', '/v1/since/visit'],
  ['POST', '/v1/errands/:id/approve'],
] as const

const RELEASE_ROUTES = [
  ['POST', '/signals/:id/promote'],
  ['POST', '/signals/:id/dismiss'],
] as const

const allowed = (method: string, route: string): readonly Caller[] | 'public' => {
  const rule = ruleFor(method, route)
  if (!rule) throw new Error(`no policy row for ${method} ${route}`)
  return rule.callers
}

describe('the policy table', () => {
  test('has a row for every route of the OpenAPI document', async () => {
    const found = await routes()
    expect(found.length).toBeGreaterThan(30)
    const missing = found.filter(({ method, route }) => !ruleFor(method, route))
    expect(missing).toEqual([])
  })

  test('only GET /health is public', async () => {
    const open = (await routes()).filter(({ method, route }) => allowed(method, route) === 'public')
    expect(open).toEqual([{ method: 'GET', route: '/health' }])
  })

  test('the owner is on every row that is not public', () => {
    for (const rule of POLICY) if (rule.callers !== 'public') expect(rule.callers).toContain('owner')
  })

  test('the read token is refused on every route that is not a GET /v1 read', async () => {
    for (const { method, route } of await routes()) {
      const callers = allowed(method, route)
      if (callers === 'public' || !callers.includes('read')) continue
      expect({ method, v1: route.startsWith('/v1/') }).toEqual({ method: 'GET', v1: true })
    }
  })

  test('the read token cannot read the whole text of a Decision, an artifact or a page', () => {
    for (const route of ['/v1/decisions', '/v1/decisions/:id', '/v1/artifacts', '/v1/artifacts/:id', '/v1/pages']) {
      expect(allowed('GET', route)).not.toContain('read')
      expect(allowed('GET', route)).toContain('agent')
    }
  })

  test('the throughput read names tenants and repos of work repos: a lead gets it redacted, the read token not at all', () => {
    expect(allowed('GET', '/v1/throughput')).toEqual(['owner', 'orchestrator', 'agent'])
  })

  test('failed test names are a repo’s own words: a lead reads them, the read token does not', () => {
    expect(allowed('GET', '/v1/test-failures')).toEqual(['owner', 'orchestrator', 'agent'])
  })

  test('the project digests are a read route: owner, orchestrator, agent and the read token (which gets no words of a work repo)', async () => {
    expect(allowed('GET', '/v1/projects/digests')).toEqual(['owner', 'orchestrator', 'agent', 'read'])
    expect(ruleFor('GET', '/v1/projects/digests')?.route).toBe('/v1/projects/digests')
    expect((await routes()).some(({ method, route }) => method === 'GET' && route === '/v1/projects/digests')).toBe(
      true,
    )
    expect(allowed('GET', '/projects')).toEqual(['owner', 'orchestrator', 'agent'])
  })

  test("a project's plan rows are a read route: a lead reads them, and so is project show", async () => {
    expect(allowed('GET', '/v1/projects/:name/plan')).toEqual(['owner', 'orchestrator', 'agent', 'read'])
    expect((await routes()).some(({ method, route }) => method === 'GET' && route === '/v1/projects/:name/plan')).toBe(
      true,
    )
    expect(allowed('GET', '/projects/:name')).toEqual(['owner', 'orchestrator', 'agent'])
  })

  test("the machine is allowed on exactly the door's three calls", async () => {
    const machine = (await routes())
      .filter(({ method, route }) => {
        const callers = allowed(method, route)
        return callers !== 'public' && callers.includes('machine')
      })
      .map(({ method, route }) => `${method} ${route}`)
    expect(machine.sort()).toEqual(['POST /door/reports', 'POST /signals/alerts', 'POST /signals/feedback'])
  })

  test('the signal token is allowed on exactly POST /signals', async () => {
    const signal = (await routes())
      .filter(({ method, route }) => {
        const callers = allowed(method, route)
        return callers !== 'public' && callers.includes('signal')
      })
      .map(({ method, route }) => `${method} ${route}`)
    expect(signal).toEqual(['POST /signals'])
  })

  test('a lead may read the capacity in force, and nothing else of the capacity routes', () => {
    expect(allowed('GET', '/capacity')).toEqual(['owner', 'orchestrator', 'agent'])
    for (const route of ['/capacity/refresh', '/capacity/admit'] as const) {
      expect(allowed('POST', route)).toEqual(['owner', 'orchestrator'])
    }
  })

  test("the accounts' status is a read route; a mode override is the owner's and the orchestrator's, never a lead's or the read token's", () => {
    expect(allowed('GET', '/v1/accounts')).toEqual(['owner', 'orchestrator', 'agent', 'read'])
    for (const method of ['POST', 'DELETE'] as const) {
      expect(allowed(method, '/v1/accounts/:id/mode')).toEqual(['owner', 'orchestrator'])
    }
  })

  test("a lead has the routes it was refused for routine acts; the queue's order and prio stay the owner's", () => {
    for (const [method, route] of [
      ['GET', '/v1/errands'],
      ['POST', '/v1/errands/:id/done'],
      ['GET', '/door/routes'],
      ['POST', '/door/routes'],
      ['GET', '/projects'],
      ['GET', '/projects/:name'],
      ['POST', '/projects/sync'],
      ['GET', '/queue'],
    ] as const) {
      expect(allowed(method, route)).toEqual(['owner', 'orchestrator', 'agent'])
    }
    for (const [method, route] of [
      ['GET', '/queue/order'],
      ['PUT', '/queue'],
      ['PUT', '/queue/prio'],
      ['POST', '/v1/errands/:id/approve'],
      ['POST', '/v1/errands/:id/turn-back'],
    ] as const) {
      expect(allowed(method, route)).not.toContain('agent')
    }
  })

  test('an agent is not allowed on an owner verb', () => {
    for (const [method, route] of [
      ['POST', '/issues/:id/reopen'],
      ['POST', '/v1/decisions/:id/answer'],
      ['POST', '/issues'],
      ['POST', '/issues/:id/cancel'],
      ['POST', '/v1/issues/:id/amend'],
      ['POST', '/issues/:id/pause'],
      ['POST', '/issues/:id/answer'],
      ['POST', '/issues/:id/prio'],
      ['PUT', '/queue'],
      ['PUT', '/queue/prio'],
      ['POST', '/v1/loops/:name/run'],
      ['POST', '/v1/artifacts/:id/verdict'],
      ...RELEASE_ROUTES,
    ] as const) {
      expect(allowed(method, route)).toEqual(['owner', 'orchestrator'])
    }
    for (const [method, route] of PERSON_ROUTES) expect(allowed(method, route)).toEqual(['owner'])
  })

  test('the orchestrator may cancel, note, answer, reopen and file, and may not judge or do the owner hands', () => {
    for (const [method, route] of [
      ['POST', '/issues'],
      ['POST', '/issues/:id/cancel'],
      ['POST', '/issues/:id/note'],
      ['POST', '/issues/:id/answer'],
      ['POST', '/issues/:id/reopen'],
      ['POST', '/v1/decisions/:id/answer'],
      ['POST', '/v1/sessions/:session/note'],
    ] as const) {
      expect(allowed(method, route)).toContain('orchestrator')
    }
    for (const [method, route] of PERSON_ROUTES) expect(allowed(method, route)).not.toContain('orchestrator')
  })

  test('the orchestrator may release or refuse a quarantined signal; agent, read, signal and machine may not', () => {
    for (const [method, route] of RELEASE_ROUTES) {
      const callers = allowed(method, route)
      expect(callers).toContain('orchestrator')
      for (const caller of ['agent', 'read', 'signal', 'machine'] as const) expect(callers).not.toContain(caller)
    }
  })

  test('a lead may call a session note but no owner verb of the Issue', () => {
    expect(allowed('POST', '/v1/sessions/:session/note')).toEqual(['owner', 'orchestrator', 'agent'])
    expect(allowed('POST', '/issues/:id/note')).toEqual(['owner', 'orchestrator', 'agent'])
    expect(allowed('POST', '/issues/:id/ship')).toEqual(['owner', 'orchestrator', 'agent'])
    expect(allowed('POST', '/v1/decisions/:id/take-default')).toEqual(['owner', 'orchestrator', 'agent'])
    // a lead answers the owner's annotations on its own Issue (the use case gates the attempt); the owner's own annotation verbs stay person-only
    expect(allowed('POST', '/v1/artifacts/:id/annotations/:annotationId/reply')).toEqual([
      'owner',
      'orchestrator',
      'agent',
    ])
    expect(allowed('POST', '/v1/artifacts/:id/annotations')).toEqual(['owner'])
  })

  test('a route without a row has no entry', () => {
    expect(ruleFor('POST', '/v1/brand-new')).toBeUndefined()
    expect(ruleFor('DELETE', '/health')).toBeUndefined()
  })
})

describe('the auth plugin over HTTP', () => {
  const call = (method: string, path: string, token?: string) =>
    app.handle(
      new Request(`http://localhost${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} }),
    )

  test('no token and an unknown token are 401 unauthorized', async () => {
    for (const token of [undefined, 'nope-nope-nope-nope']) {
      const response = await call('GET', '/v1/loops', token)
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ code: 'unauthorized' })
    }
  })

  test('an unknown route is 401 without a token and 404 with one', async () => {
    for (const path of ['/spawns', '/v1/nowhere']) {
      const stranger = await call('GET', path)
      expect(stranger.status).toBe(401)
      expect(await stranger.json()).toMatchObject({ code: 'unauthorized' })
      expect((await call('GET', path, TOKENS.owner)).status).toBe(404)
    }
  })

  test('a caller without a token is 401 before the body is validated', async () => {
    const post = (token?: string) =>
      app.handle(
        new Request('http://localhost/issues', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ nothing: 'the schema accepts' }),
        }),
      )
    expect(await (await post(TOKENS.owner)).json()).toMatchObject({ code: 'invalid_request' })
    const stranger = await post()
    expect(stranger.status).toBe(401)
    expect(await stranger.json()).toMatchObject({ code: 'unauthorized' })
  })

  // On Elysia 1.4 `derive` also runs before validation, so no request tells the two apart; Elysia 2 runs it after.
  test('auth hooks in as a transform, never as a derive or a hook that runs after validation', () => {
    const { event } = auth(TOKENS)
    expect(event.transform?.map((hook) => hook.subType)).toEqual([undefined])
    expect(event.beforeHandle ?? []).toEqual([])
  })

  test('a token that is not a bearer is 401', async () => {
    const response = await app.handle(
      new Request('http://localhost/v1/loops', { headers: { authorization: TOKENS.owner } }),
    )
    expect(response.status).toBe(401)
  })

  test('a caller the row does not list is 403 forbidden', async () => {
    const response = await call('POST', '/v1/loops/steward/run', TOKENS.agent)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'forbidden' })
    expect((await call('GET', '/capacity', TOKENS.read)).status).toBe(403)
    expect((await call('POST', '/signals/alerts', TOKENS.read)).status).toBe(403)
    expect((await call('POST', '/issues/issue_1/reopen', TOKENS.machine)).status).toBe(403)
    // a lead lists Errands, reads its project and the queue; the queue's prio stays the owner's, and the read token sees no Errand
    for (const path of ['/v1/errands', '/projects', '/queue', '/door/routes']) {
      expect((await call('GET', path, TOKENS.agent)).status).not.toBe(403)
    }
    expect((await call('GET', '/v1/errands', TOKENS.read)).status).toBe(403)
    expect((await call('PUT', '/queue/prio', TOKENS.agent)).status).toBe(403)
    for (const [method, path] of [
      ['GET', '/v1/loops'],
      ['POST', '/issues'],
      ['POST', '/signals/alerts'],
      ['POST', '/signals/feedback'],
      ['POST', '/v1/issues/issue_1/close'],
    ] as const) {
      expect((await call(method, path, TOKENS.signal)).status).toBe(403)
    }
  })

  test('a 403 for a known caller names the callers that may use the route', async () => {
    const body = async (path: string, token: string) =>
      ((await (await call('POST', path, token)).json()) as { error: string }).error
    expect(await body('/signals/s1/promote', TOKENS.agent)).toBe(
      'the agent token may not use POST /signals/:id/promote: only the owner, orchestrator tokens may use it',
    )
    expect(await body('/v1/errands/e1/approve', TOKENS.orchestrator)).toBe(
      'the orchestrator token may not use POST /v1/errands/:id/approve: only the owner token may use it',
    )
    expect(await body('/issues', TOKENS.agent)).toContain('(only the owner, orchestrator tokens may use it)')
  })

  test('a listed caller passes the plugin (the unwired route answers 503)', async () => {
    for (const caller of ['owner', 'agent', 'read'] as const) {
      expect((await call('GET', '/v1/loops', TOKENS[caller])).status).toBe(503)
    }
    expect((await call('POST', '/v1/loops/steward/run', TOKENS.owner)).status).toBe(503)
    expect((await call('POST', '/signals', TOKENS.signal)).status).not.toBe(403)
  })

  test('the orchestrator is refused on a PERSON row over HTTP, and an unset token is no caller', async () => {
    for (const path of ['/v1/artifacts/a1/annotations', '/v1/errands/e1/approve']) {
      const response = await call('POST', path, TOKENS.orchestrator)
      expect(response.status).toBe(403)
    }
    // a verdict is an owner row since 2541: the orchestrator passes the plugin (the unwired route answers 503, never 403); a lead does not
    expect((await call('POST', '/v1/artifacts/a1/verdict', TOKENS.orchestrator)).status).not.toBe(403)
    expect((await call('POST', '/v1/artifacts/a1/verdict', TOKENS.agent)).status).toBe(403)
    // an Errand's done is the owner's and a lead's own: both pass the plugin (the unwired route answers 503, never 403); the read token does not
    expect((await call('POST', '/v1/errands/e1/done', TOKENS.orchestrator)).status).not.toBe(403)
    expect((await call('POST', '/v1/errands/e1/done', TOKENS.agent)).status).not.toBe(403)
    expect((await call('POST', '/v1/errands/e1/done', TOKENS.read)).status).toBe(403)
    const without = createApp({
      tokens: { owner: TOKENS.owner },
      health: { read: () => Promise.reject(new Error('unused')) },
    })
    const response = await without.handle(
      new Request('http://localhost/issues/issue_1/cancel', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKENS.orchestrator}` },
      }),
    )
    expect(response.status).toBe(401)
  })

  test('resolveCaller names the orchestrator by its token, and no one by an unset one', () => {
    expect(resolveCaller(TOKENS, `Bearer ${TOKENS.orchestrator}`)).toBe('orchestrator')
    expect(resolveCaller({ owner: TOKENS.owner }, `Bearer ${TOKENS.orchestrator}`)).toBeNull()
  })

  test('GET /v1/schema/project serves the project.yaml JSON Schema to a reader, with no planning wired', async () => {
    const read = { headers: { authorization: `Bearer ${TOKENS.read}` } }
    const response = await app.handle(new Request('http://localhost/v1/schema/project', read))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(projectJsonSchema())
    expect((await app.handle(new Request('http://localhost/v1/schema/project'))).status).toBe(401)
  })

  test('GET /health needs no token', async () => {
    expect((await call('GET', '/health')).status).not.toBe(401)
  })

  test('the OpenAPI document is public only when docs is on', async () => {
    expect((await call('GET', OPENAPI_PATH)).status).toBe(200)
    const prod = createApp({ tokens: TOKENS, health: { read: () => Promise.reject(new Error('unused')) } })
    const authorized = { headers: { authorization: `Bearer ${TOKENS.owner}` } }
    expect((await prod.handle(new Request(`http://localhost${OPENAPI_PATH}`, authorized))).status).toBe(404)
  })
})
