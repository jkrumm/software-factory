import { describe, expect, test } from 'bun:test'
import * as z from 'zod'
import { projectJsonSchema } from '@software-factory/contract/project'
import { createApp, OPENAPI_PATH } from '../src/api/app.ts'
import { auth, resolveCaller, resolvePrincipal } from '../src/api/auth.ts'
import { type Caller, permits, POLICY, type Rule, ruleFor } from '../src/api/policy.ts'
import { VIEW_READ_IDS } from '@software-factory/contract'
import { MEMBER_NAMES } from '../src/kernel/events.ts'
import { leadToken, memberToken } from '../src/kernel/member-token.ts'

const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  signal: 'signal-token-0123456789',
  orchestrator: 'orchestrator-token-0123456789',
  read: 'read-token-0123456789',
  console: 'console-token-0123456789',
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
    { method: 'POST', route: '/slots/green' },
    { method: 'POST', route: '/slots/answered' },
    { method: 'POST', route: '/merge-windows' },
  ]
}

const PERSON_ROUTES = [
  ['POST', '/v1/artifacts/:id/annotations'],
  ['PATCH', '/v1/artifacts/:id/annotations/:annotationId'],
  ['DELETE', '/v1/artifacts/:id/annotations/:annotationId'],
  ['POST', '/v1/artifact-collections/:id/read'],
  ['POST', '/v1/since/visit'],
] as const

/** The owner's acts the orchestrator may record on his word, marked as relayed. */
const RELAYED_ROUTES = [
  ['POST', '/v1/artifacts/:id/read'],
  ['POST', '/v1/errands/:id/approve'],
] as const

/** The team's verbs (class collab): the owner, his delegate and the members, never a lead. */
const COLLAB_ROUTES = [
  ['POST', '/issues'],
  ['POST', '/v1/issues/:id/amend'],
  ['POST', '/issues/:id/cancel'],
  ['POST', '/issues/:id/seat'],
  ['POST', '/issues/:id/prio'],
  ['POST', '/planning/after'],
  ['POST', '/planning/unafter'],
  ['POST', '/issues/:id/link'],
  ['POST', '/issues/:id/unlink'],
  ['POST', '/issues/:id/supersede'],
  ['POST', '/v1/errands/:id/turn-back'],
  ['POST', '/v1/team/log'],
  ['POST', '/v1/team/refer'],
  ['POST', '/v1/team/take'],
  ['POST', '/v1/team/decline'],
  ['POST', '/v1/team/note'],
  ['POST', '/v1/team/pause'],
] as const

/** A chat agent's writes: what files and steers work, its own chat's verbs and the test slots. Never an answer, a verdict or a steer of the factory. */
const THREAD_WRITES = [
  'POST /issues',
  'POST /v1/issues/:id/amend',
  'POST /v1/issues/:id/name',
  'POST /v1/marks/:id/reply',
  'POST /v1/marks/file',
  ...['cancel', 'seat', 'prio', 'note', 'pause', 'refile', 'link', 'unlink', 'supersede'].map(
    (verb) => `POST /issues/:id/${verb}`,
  ),
  'POST /planning/after',
  'POST /planning/unafter',
  'POST /v1/artifacts',
  ...['links', 'revisions', 'retire', 'restore', 'annotations/:annotationId/reply'].map(
    (verb) => `POST /v1/artifacts/:id/${verb}`,
  ),
  'POST /v1/artifact-collections',
  'POST /v1/artifact-collections/:id',
  'POST /v1/artifact-collections/:id/pin',
  'POST /v1/artifact-collections/:id/unpin',
  'PUT /slots/:id',
  'PUT /queue',
  'POST /v1/queue/next',
  'DELETE /v1/queue/next/:issue',
  'PUT /v1/queue/places/:project',
  'DELETE /v1/queue/places/:project',
  'DELETE /slots/:id',
  'POST /slots/:id/cost',
  'POST /slots/:id/start',
  'POST /slots/green',
  'POST /slots/answered',
  'POST /v1/threads/:thread/take',
  'POST /v1/threads/:thread/say',
  'POST /v1/threads/:thread/show',
  'POST /v1/threads/:thread/end',
  'POST /v1/threads/:thread/reopen',
  'POST /v1/threads/:thread/split',
  'POST /v1/threads/:thread/join',
  'POST /v1/threads/:thread/undo',
  'POST /v1/threads/:thread/move',
  'POST /v1/threads/:thread/pass',
  'POST /v1/threads/:thread/landed',
  'POST /v1/threads/:thread/rhythm',
  'PUT /v1/threads/:thread/notes',
  'PUT /v1/threads/:thread/seat',
  'POST /v1/threads/:thread/name',
  'POST /signals',
  'POST /v1/sessions/:session/note',
  'POST /v1/errands/requests',
  ...['check', 'done', 'turn-back'].map((verb) => `POST /v1/errands/:id/${verb}`),
  'POST /merge-windows',
  'POST /projects/sync',
  'POST /planning/pass',
  ...['rank', 'pause', 'resume', 'close'].map((verb) => `POST /v1/plans/${verb}`),
]

const RELEASE_ROUTES = [
  ['POST', '/signals/:id/promote'],
  ['POST', '/signals/:id/dismiss'],
] as const

/** Who holds a configured or derived token on a row; the Console listener's own caller has its describe below. */
const allowed = (method: string, route: string): readonly Caller[] | 'public' => {
  const rule = ruleFor(method, route)
  if (!rule) throw new Error(`no policy row for ${method} ${route}`)
  return rule.callers === 'public' ? 'public' : rule.callers.filter((caller) => caller !== 'console')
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

  test('the read token cannot read the whole text of a Decision, a list of artifacts or a page', () => {
    for (const route of [
      '/v1/decisions',
      '/v1/decisions/:id',
      '/v1/artifacts',
      '/v1/artifact-collections',
      '/v1/pages',
    ]) {
      expect(allowed('GET', route)).not.toContain('read')
      expect(allowed('GET', route)).toContain('agent')
    }
  })

  test('the read token reads one artifact by id (the handler hides a work repo’s), never the list', () => {
    expect(allowed('GET', '/v1/artifacts/:id')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'member',
      'read',
      'thread',
    ])
  })

  test('the throughput read names tenants and repos of work repos: a lead gets it redacted, the read token not at all', () => {
    expect(allowed('GET', '/v1/throughput')).toEqual(['owner', 'orchestrator', 'hermes', 'agent', 'member', 'thread'])
  })

  test('failed test names are a repo’s own words: a lead reads them, the read token does not', () => {
    expect(allowed('GET', '/v1/test-failures')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'member',
      'thread',
    ])
  })

  test("the letter quotes the team's words: its narrow row keeps the read token off", () => {
    expect(allowed('GET', '/v1/letter')).toEqual(['owner', 'orchestrator', 'hermes', 'agent', 'member', 'thread'])
  })

  test("a project's plan rows are a read route: a lead reads them, and so is project show", async () => {
    expect(allowed('GET', '/v1/projects/:name/plan')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'read',
      'member',
      'thread',
    ])
    expect((await routes()).some(({ method, route }) => method === 'GET' && route === '/v1/projects/:name/plan')).toBe(
      true,
    )
    expect(allowed('GET', '/projects/:name')).toEqual(['owner', 'orchestrator', 'hermes', 'agent', 'member', 'thread'])
  })

  test('the planning context packet is a read route: a sitting, a lead and the read token read it', async () => {
    expect(allowed('GET', '/v1/planning/context')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'read',
      'member',
      'thread',
    ])
    expect((await routes()).some(({ method, route }) => method === 'GET' && route === '/v1/planning/context')).toBe(
      true,
    )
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

  test('the Iris server is allowed on exactly POST /v1/threads/say', async () => {
    const iris = (await routes())
      .filter(({ method, route }) => {
        const callers = allowed(method, route)
        return callers !== 'public' && callers.includes('iris')
      })
      .map(({ method, route }) => `${method} ${route}`)
    expect(iris).toEqual(['POST /v1/threads/say'])
  })

  test('the hermes caller takes the owner rows and is off the verdict, the approve, the read mark, the Errand close and the team record', () => {
    for (const [method, route] of [
      ['POST', '/v1/decisions/:id/answer'],
      ['POST', '/issues/:id/pause'],
      ['PUT', '/queue'],
      ['POST', '/v1/plans/pause'],
      ['POST', '/signals'],
      ['GET', '/v1/errands'],
    ] as const) {
      expect(allowed(method, route)).toContain('hermes')
    }
    for (const [method, route] of [
      ['POST', '/v1/artifacts/:id/verdict'],
      ['POST', '/v1/errands/:id/approve'],
      ['POST', '/v1/artifacts/:id/read'],
      ['POST', '/v1/errands/:id/done'],
      ['POST', '/v1/team/note'],
      ['POST', '/v1/team/resume'],
      ['POST', '/issues/:id/ship'],
      ['POST', '/v1/artifact-collections/:id/read'],
    ] as const) {
      expect(allowed(method, route)).not.toContain('hermes')
    }
  })

  test('the hermes caller is on no lead-only, door or person row', async () => {
    const lead: readonly Caller[] = ['owner', 'orchestrator', 'agent']
    const wrong = (await routes())
      .filter(({ method, route }) => {
        const callers = allowed(method, route)
        if (callers === 'public' || !callers.includes('hermes')) return false
        return lead.every((c) => callers.includes(c)) && callers.length === lead.length
      })
      .map(({ method, route }) => `${method} ${route}`)
    expect(wrong).toEqual([])
  })

  test('a lead may read the capacity in force, and nothing else of the capacity routes', () => {
    expect(allowed('GET', '/capacity')).toEqual(['owner', 'orchestrator', 'hermes', 'agent', 'member', 'thread'])
    for (const route of ['/capacity/refresh', '/capacity/admit'] as const) {
      expect(allowed('POST', route)).toEqual(['owner', 'orchestrator', 'hermes'])
    }
  })

  test("the accounts' status is a read route; a mode override is the owner's and the orchestrator's, never a lead's or the read token's", () => {
    expect(allowed('GET', '/v1/accounts')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'read',
      'member',
      'thread',
    ])
    expect(allowed('GET', '/v1/accounts/lines')).toEqual(allowed('GET', '/v1/accounts'))
    for (const method of ['POST', 'DELETE'] as const) {
      expect(allowed(method, '/v1/accounts/:id/mode')).toEqual(['owner', 'orchestrator', 'hermes'])
    }
    expect(allowed('POST', '/v1/accounts/short-order')).toEqual(['owner', 'orchestrator', 'hermes'])
  })

  test('a lead and a member close an Errand; Hermes does not', () => {
    expect(allowed('POST', '/v1/errands/:id/done')).toEqual(['owner', 'orchestrator', 'agent', 'member', 'thread'])
  })

  test("a lead has the routes it was refused for routine acts; the queue's order and prio stay the owner's", () => {
    for (const [method, route] of [
      ['GET', '/v1/errands'],
      ['GET', '/v1/errands/:id'],
      ['GET', '/v1/yours'],
      ['GET', '/v1/settled'],
      ['GET', '/door/routes'],
      ['GET', '/projects'],
      ['GET', '/projects/:name'],
      ['GET', '/queue'],
    ] as const) {
      expect(allowed(method, route)).toEqual(['owner', 'orchestrator', 'hermes', 'agent', 'member', 'thread'])
    }
    expect(allowed('POST', '/door/routes')).toEqual(['owner', 'orchestrator', 'agent'])
    // a chat's agent syncs after it lands a plan
    expect(allowed('POST', '/projects/sync')).toEqual(['owner', 'orchestrator', 'agent', 'thread'])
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

  test('a lead asks, stops and ends a probe chat, and writes in no chat otherwise', () => {
    expect(allowed('POST', '/v1/threads/:thread/stop')).toEqual(['owner', 'orchestrator', 'hermes'])
    for (const route of ['/v1/threads/probe', '/v1/threads/:thread/probe-end', '/v1/threads/:thread/probe-stop']) {
      expect(allowed('POST', route)).toEqual(['owner', 'orchestrator', 'agent', 'hermes'])
    }
    for (const verb of ['messages', 'end', 'take', 'say']) {
      expect(allowed('POST', `/v1/threads/:thread/${verb}`)).not.toContain('agent')
    }
  })

  test('a return of an Errand is a lead’s and an asker’s verb too, and a member’s', () => {
    expect(allowed('POST', '/v1/errands/:id/return')).toEqual(['owner', 'orchestrator', 'hermes', 'member', 'agent'])
  })

  test('an agent is not allowed on an owner verb', () => {
    for (const [method, route] of COLLAB_ROUTES) {
      const hermes: Caller[] = route.startsWith('/v1/team/') ? [] : ['hermes']
      // what files and steers work, a chat's agent does too (`THREAD_WRITES`)
      const thread: Caller[] = THREAD_WRITES.includes(`${method} ${route}`) ? ['thread'] : []
      expect(allowed(method, route)).toEqual(['owner', 'orchestrator', ...hermes, 'member', ...thread])
    }
    for (const [method, route] of [
      ['POST', '/issues/:id/reopen'],
      ['POST', '/v1/decisions/:id/answer'],
      ['POST', '/issues/:id/pause'],
      ['POST', '/issues/:id/answer'],
      ['PUT', '/queue'],
      ['PUT', '/queue/prio'],
      ['POST', '/v1/loops/:name/run'],
      ...RELEASE_ROUTES,
    ] as const) {
      const thread: Caller[] = THREAD_WRITES.includes(`${method} ${route}`) ? ['thread'] : []
      expect(allowed(method, route)).toEqual(['owner', 'orchestrator', 'hermes', ...thread])
    }
    for (const [method, route] of [
      ['POST', '/v1/artifacts/:id/verdict'],
      ['POST', '/v1/team/resume'],
      ...RELAYED_ROUTES,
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
    expect(allowed('POST', '/v1/sessions/:session/note')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'member',
      'thread',
    ])
    expect(allowed('POST', '/issues/:id/note')).toEqual([
      'owner',
      'orchestrator',
      'hermes',
      'agent',
      'member',
      'thread',
    ])
    expect(allowed('POST', '/issues/:id/ship')).toEqual(['owner', 'orchestrator', 'agent'])
    expect(allowed('POST', '/v1/decisions/:id/take-default')).toEqual(['owner', 'orchestrator', 'agent'])
    // a lead answers the owner's annotations on its own Issue (the use case gates the attempt); the owner's own annotation verbs stay person-only
    expect(allowed('POST', '/v1/artifacts/:id/annotations/:annotationId/reply')).toEqual([
      'owner',
      'orchestrator',
      'agent',
      'thread',
    ])
    expect(allowed('POST', '/v1/artifacts/:id/annotations')).toEqual(['owner'])
  })

  test('the thread caller reads what a member reads, and writes what files and steers work', () => {
    const rows = POLICY.filter((rule) => rule.callers !== 'public' && rule.callers.includes('thread'))
    expect(
      rows
        .filter((rule) => rule.method !== 'GET')
        .map((rule) => `${rule.method} ${rule.route}`)
        .toSorted(),
    ).toEqual(THREAD_WRITES.toSorted())
    const members = POLICY.filter((rule) => rule.callers !== 'public' && rule.callers.includes('member'))
    expect(rows.filter((rule) => rule.method === 'GET').map((rule) => rule.route)).toEqual(
      members.filter((rule) => rule.method === 'GET' && rule.route !== '/v1/packet/:member').map((rule) => rule.route),
    )
  })

  test('a route without a row has no entry', () => {
    expect(ruleFor('POST', '/v1/brand-new')).toBeUndefined()
    expect(ruleFor('DELETE', '/health')).toBeUndefined()
  })
})

describe('the Console listener caller', () => {
  /** The writes the listener forwards: it builds its patterns from the rows that name `console`. */
  const CONSOLE_WRITES = [
    'DELETE /v1/accounts/:id/mode',
    'DELETE /v1/artifact-collections/:id/unread',
    'DELETE /v1/artifacts/:id/annotations/:annotationId',
    'DELETE /v1/artifacts/:id/unread',
    'DELETE /v1/insights/:id/not-useful',
    'DELETE /v1/limits/:hour/correct',
    'DELETE /v1/queue/next/:issue',
    'DELETE /v1/queue/places/:project',
    'PATCH /v1/artifacts/:id/annotations/:annotationId',
    'POST /issues/:id/note',
    'POST /issues/:id/pause',
    'POST /signals/:id/dismiss',
    'POST /signals/:id/promote',
    'POST /v1/accounts/:id/mode',
    'POST /v1/accounts/short-order',
    'POST /v1/artifact-collections/:id/pin',
    'POST /v1/artifact-collections/:id/read',
    'POST /v1/artifact-collections/:id/unpin',
    'POST /v1/artifact-collections/:id/unread',
    'POST /v1/artifacts/:id/annotations',
    'POST /v1/artifacts/:id/read',
    'POST /v1/artifacts/:id/unread',
    'POST /v1/artifacts/:id/verdict',
    'POST /v1/decisions/:id/answer',
    'POST /v1/decisions/:id/change',
    'POST /v1/desk/push',
    'POST /v1/errands/:id/approve',
    'POST /v1/errands/:id/check',
    'POST /v1/errands/:id/done',
    'POST /v1/errands/:id/push',
    'POST /v1/errands/:id/return',
    'POST /v1/errands/:id/turn-back',
    'POST /v1/gates/:id/answer',
    'POST /v1/insights/:id/not-useful',
    'POST /v1/limits/:hour/correct',
    'POST /v1/looked',
    'POST /v1/machines/macbook/mode',
    'POST /v1/matters/:id/later',
    'POST /v1/not-useful',
    'POST /v1/not-useful/undo',
    'POST /v1/permissions/:id/restore',
    'POST /v1/permissions/:id/withdraw',
    'POST /v1/plans/pause',
    'POST /v1/plans/resume',
    'POST /v1/products/:key/pin',
    'POST /v1/products/:key/unpin',
    'POST /v1/queue/next',
    'POST /v1/sessions/:session/note',
    'POST /v1/since/visit',
    'POST /v1/threads',
    'POST /v1/threads/:thread/end',
    'POST /v1/threads/:thread/join',
    'POST /v1/threads/:thread/messages',
    'POST /v1/threads/:thread/move',
    'POST /v1/threads/:thread/name',
    'POST /v1/threads/:thread/pass',
    'POST /v1/threads/:thread/pin',
    'POST /v1/threads/:thread/read',
    'POST /v1/threads/:thread/reopen',
    'POST /v1/threads/:thread/retry',
    'POST /v1/threads/:thread/rhythm',
    'POST /v1/threads/:thread/split',
    'POST /v1/threads/:thread/stop',
    'POST /v1/threads/:thread/undo',
    'POST /v1/threads/:thread/unpin',
    'POST /v1/threads/:thread/unread',
    'POST /v1/threads/files',
    'POST /v1/threads/say',
    'POST /v1/threads/say/undo',
    'PUT /v1/queue/lend',
    'PUT /v1/queue/places/:project',
    'PUT /v1/threads/:thread/notes',
    'PUT /v1/threads/:thread/seat',
  ]

  const send = (method: string, path: string, token: string) =>
    app.handle(new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${token}` } }))

  test('the write rows that name console are exactly these', () => {
    const named = POLICY.filter((row) => row.method !== 'GET' && row.callers !== 'public')
      .filter((row) => (row.callers as readonly Caller[]).includes('console'))
      .map((row) => `${row.method} ${row.route}`)
    expect(named.toSorted()).toEqual(CONSOLE_WRITES)
  })

  test('console is on every GET row under /v1 and, outside it, on GET /capacity alone', () => {
    const reads = POLICY.filter((row) => row.method === 'GET' && row.callers !== 'public')
    for (const row of reads) {
      expect([row.route, (row.callers as readonly Caller[]).includes('console')]).toEqual([
        row.route,
        row.route.startsWith('/v1/') || row.route === '/capacity',
      ])
    }
  })

  test('console may make every read a view binds: a view reads as whoever opened it', async () => {
    const paths = Document.parse(await (await app.handle(new Request(`http://localhost${OPENAPI_PATH}`))).json()).paths
    const routeOf = new Map(
      Object.entries(paths).flatMap(([path, item]) =>
        Object.entries(item).flatMap(([method, operation]) => {
          const id = z.object({ operationId: z.string() }).safeParse(operation)
          return method === 'get' && id.success
            ? [[id.data.operationId, path.replace(/\{([^}]+)\}/g, ':$1')] as const]
            : []
        }),
      ),
    )
    const refused = VIEW_READ_IDS.filter((read) => {
      const callers = ruleFor('GET', routeOf.get(read) ?? '')?.callers
      return callers === undefined || callers === 'public' || !callers.includes('console')
    })
    expect(refused).toEqual([])
  })

  test('its token files no Issue, switches no queue and ranks no plan, and the refusal of others does not name it', async () => {
    for (const [method, path] of [
      ['POST', '/issues'],
      ['PUT', '/queue'],
      ['POST', '/v1/plans/rank'],
    ] as const) {
      const response = await send(method, path, TOKENS.console)
      expect([path, response.status]).toEqual([path, 403])
    }
    expect(await (await send('PUT', '/queue', TOKENS.agent)).text()).not.toContain('console')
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
    expect((await call('GET', '/v1/errands/errand_1', TOKENS.agent)).status).not.toBe(403)
    expect((await call('GET', '/v1/errands/errand_1', TOKENS.read)).status).toBe(403)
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
      'the agent token may not use POST /signals/:id/promote: only the owner, orchestrator, hermes tokens may use it',
    )
    expect(await body('/v1/since/visit', TOKENS.orchestrator)).toBe(
      'the orchestrator token may not use POST /v1/since/visit: only the owner token may use it',
    )
    expect(await body('/issues', TOKENS.agent)).toContain(
      '(only the owner, orchestrator, hermes, member, thread tokens may use it)',
    )
  })

  test('a listed caller passes the plugin (the unwired route answers 503)', async () => {
    for (const caller of ['owner', 'agent', 'read'] as const) {
      expect((await call('GET', '/v1/loops', TOKENS[caller])).status).toBe(503)
    }
    expect((await call('POST', '/v1/loops/steward/run', TOKENS.owner)).status).toBe(503)
    expect((await call('POST', '/signals', TOKENS.signal)).status).not.toBe(403)
  })

  test('the orchestrator is refused on a PERSON row over HTTP, and an unset token is no caller', async () => {
    for (const path of ['/v1/artifacts/a1/annotations', '/v1/since/visit']) {
      const response = await call('POST', path, TOKENS.orchestrator)
      expect(response.status).toBe(403)
    }
    // the relayed rows pass for the orchestrator and stay shut to a lead
    for (const path of ['/v1/artifacts/a1/read', '/v1/errands/e1/approve']) {
      expect((await call('POST', path, TOKENS.orchestrator)).status).not.toBe(403)
      expect((await call('POST', path, TOKENS.agent)).status).toBe(403)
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

describe("a lead's own token", () => {
  const LEAD = leadToken(TOKENS.owner, 'lead-12-3')
  const [key = '', hex = ''] = LEAD.split('.')
  const status = async (method: string, route: string, token: string) => {
    const path = route.replace(/:[A-Za-z]+/g, '1').replace('*', 'x')
    const response = await app.handle(
      new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${token}` } }),
    )
    return response.status
  }

  test('resolves to agent and names the lead; the other tokens resolve as before', () => {
    expect(resolvePrincipal(TOKENS, `Bearer ${LEAD}`)).toEqual({ caller: 'agent', lead: 'lead-12-3' })
    expect(resolvePrincipal(TOKENS, `Bearer ${TOKENS.agent}`)).toEqual({ caller: 'agent' })
    expect(resolvePrincipal(TOKENS, `Bearer ${TOKENS.owner}`)).toEqual({ caller: 'owner' })
    expect(resolvePrincipal(TOKENS, `Bearer ${TOKENS.read}`)).toEqual({ caller: 'read' })
  })

  test('is refused exactly where the shared agent token is, on every route', async () => {
    const differing: string[] = []
    let refused = 0
    for (const { method, route } of await routes()) {
      const [own, shared] = await Promise.all([status(method, route, LEAD), status(method, route, TOKENS.agent)])
      if (own === 401 || (own === 403) !== (shared === 403)) differing.push(`${method} ${route}: ${own} ${shared}`)
      if (shared === 403) refused++
    }
    expect(differing).toEqual([])
    expect(refused).toBeGreaterThan(10)
  })

  test.each([
    ['a changed key', `lead-12-4.${hex}`],
    ['a changed hex', `${key}.${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`],
    ['the hex of another key', `${key}.${leadToken(TOKENS.owner, 'lead-12-4').split('.')[1]}`],
    ['a key that is no lead', leadToken(TOKENS.owner, 'team-queue-manager')],
    ['a number past every Issue', leadToken(TOKENS.owner, 'lead-99999999999999999999-1')],
    ['another owner token', leadToken('another-owner-token-0123', 'lead-12-3')],
  ])('%s is 401', async (_, token) => {
    expect(resolvePrincipal(TOKENS, `Bearer ${token}`)).toBeNull()
    expect(await status('GET', '/v1/loops', token)).toBe(401)
  })
})

describe('the member caller', () => {
  const QM = memberToken(TOKENS.owner, 'queue-manager')
  const BM = memberToken(TOKENS.owner, 'basalt-maintainer')
  const call = (method: string, path: string, token: string, body?: unknown) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )

  test('a token derived from the owner token resolves to the member it names; no secret is configured for it', () => {
    for (const member of MEMBER_NAMES) {
      expect(resolvePrincipal(TOKENS, `Bearer ${memberToken(TOKENS.owner, member)}`)).toEqual({
        caller: 'member',
        member,
      })
    }
    expect(resolveCaller(TOKENS, `Bearer ${QM}`)).toBe('member')
    expect(QM).toMatch(/^[0-9a-f]{64}$/)
    // derived from another owner token, it is no one's
    expect(resolvePrincipal(TOKENS, `Bearer ${memberToken('another-owner-token-0123', 'queue-manager')}`)).toBeNull()
  })

  test('a token derived for a name that is no member is 401', async () => {
    const stranger = memberToken(TOKENS.owner, 'stranger')
    expect(resolvePrincipal(TOKENS, `Bearer ${stranger}`)).toBeNull()
    const response = await call('GET', '/v1/loops', stranger)
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'unauthorized' })
  })

  test('the member is on every collab row, every read-class GET and every GET a lead reads', async () => {
    for (const [method, route] of COLLAB_ROUTES) expect(allowed(method, route)).toContain('member')
    for (const { method, route } of await routes()) {
      const callers = allowed(method, route)
      if (callers === 'public' || method !== 'GET') continue
      if (callers.includes('read') || callers.includes('agent'))
        expect({ route, callers }).toEqual({ route, callers: expect.arrayContaining(['member']) })
    }
    for (const [method, route] of [
      ['POST', '/issues/:id/note'],
      ['POST', '/v1/sessions/:session/note'],
      ['POST', '/v1/artifacts'],
      ['POST', '/signals'],
      ['POST', '/v1/errands/:id/done'],
    ] as const) {
      expect(allowed(method, route)).toContain('member')
    }
  })

  test('the member is on no owner-only or person row: what harms when agents race stays withheld', () => {
    for (const [method, route] of [
      ['PUT', '/queue'],
      ['PUT', '/queue/prio'],
      ['POST', '/issues/:id/pause'],
      ['POST', '/issues/:id/reopen'],
      ['POST', '/issues/:id/answer'],
      ['POST', '/v1/decisions/:id/answer'],
      ['POST', '/v1/artifacts/:id/verdict'],
      ['POST', '/v1/errands/:id/approve'],
      ['POST', '/v1/loops/:name/run'],
      ['POST', '/capacity/admit'],
      ['POST', '/capacity/refresh'],
      ['POST', '/v1/accounts/:id/mode'],
      ['POST', '/planning/replan'],
      ['GET', '/queue/order'],
      ...RELEASE_ROUTES,
      ...PERSON_ROUTES,
    ] as const) {
      expect({ method, route, member: (allowed(method, route) as readonly Caller[]).includes('member') }).toEqual({
        method,
        route,
        member: false,
      })
    }
  })

  test("each member's forbidden verbs are 403 with the hint naming the caller class and the member", async () => {
    for (const [token, member] of [
      [QM, 'queue-manager'],
      [BM, 'basalt-maintainer'],
    ] as const) {
      for (const [method, path, route] of [
        ['PUT', '/queue', '/queue'],
        ['PUT', '/queue/prio', '/queue/prio'],
        ['POST', '/issues/issue_1/answer', '/issues/:id/answer'],
        ['POST', '/v1/decisions/d1/answer', '/v1/decisions/:id/answer'],
        ['POST', '/v1/artifacts/a1/verdict', '/v1/artifacts/:id/verdict'],
        ['POST', '/issues/issue_1/pause', '/issues/:id/pause'],
      ] as const) {
        const response = await call(method, path, token)
        expect({ path, status: response.status }).toEqual({ path, status: 403 })
        const body = (await response.json()) as { error: string; code: string }
        expect(body.code).toBe('forbidden')
        expect(body.error).toBe(
          `the member token (${member}) may not use ${method} ${route}: only the owner, orchestrator${route.endsWith('/verdict') ? '' : ', hermes'}${route.endsWith('/pause') || route === '/queue' ? ', thread' : ''} tokens may use it`,
        )
      }
    }
  })

  test("a member's note may not wake a lead: 403, before anything is written", async () => {
    const response = await call('POST', '/issues/issue_1/note', QM, { text: 'look at the drain', wake: true })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({
      code: 'forbidden',
      error: "the member token (queue-manager) may not wake a wait: a member's note never wakes",
    })
  })

  test('a member passes the plugin on its verbs and reads (the unwired routes answer 503, never 401 or 403)', async () => {
    expect((await call('GET', '/v1/loops', QM)).status).toBe(503)
    expect((await call('GET', '/v1/errands', BM)).status).not.toBe(403)
    expect((await call('POST', '/v1/errands/e1/turn-back', QM, { note: 'run it yourself' })).status).not.toBe(403)
    expect((await call('POST', '/v1/errands/e1/turn-back', TOKENS.agent, { note: 'x' })).status).toBe(403)
  })

  test("a row's members narrow the member caller to the names listed; the other callers are untouched", () => {
    const narrowed: Rule = {
      method: 'POST',
      route: '/x',
      callers: ['owner', 'orchestrator', 'member'],
      members: ['queue-manager'],
    }
    expect(permits(narrowed, 'member', 'queue-manager')).toBe(true)
    expect(permits(narrowed, 'member', 'basalt-maintainer')).toBe(false)
    expect(permits(narrowed, 'member')).toBe(false)
    expect(permits(narrowed, 'owner')).toBe(true)
    expect(permits(narrowed, 'agent')).toBe(false)
    // none of the table's rows is narrowed at the start: the owner's rule for the team is collaboration
    expect(POLICY.filter((rule) => rule.members !== undefined)).toEqual([])
  })
})
