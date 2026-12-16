import { beforeEach, describe, expect, test } from 'bun:test'
import { createApp } from '../../src/api/app.ts'
import { teamUses } from '../../src/app/team.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import { pauseState } from '../../src/domains/team/record.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { memberToken } from '../../src/kernel/member-token.ts'
import { ok } from '../../src/kernel/result.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const OWNER = 'owner-token-0123456789'
const ORCHESTRATOR = 'orchestrator-token-0123456789'
const AGENT = 'agent-token-0123456789'
const QM = memberToken(OWNER, 'queue-manager')
const BM = memberToken(OWNER, 'basalt-maintainer')

let store: ReturnType<typeof memoryTeamStore>
let clock: ReturnType<typeof fixedClock>
let app: ReturnType<typeof createApp>

beforeEach(() => {
  store = memoryTeamStore()
  clock = fixedClock('2026-12-07T08:00:00Z')
  const uow: UnitOfWork<{ team: TeamStore }> = {
    inTransaction: () => false,
    run: async (work) => work({ team: store }),
  }
  app = createApp({
    tokens: { owner: OWNER, orchestrator: ORCHESTRATOR, agent: AGENT },
    health: { read: () => Promise.reject(new Error('unused')) },
    team: teamUses({ uow, clock, ids: sequentialIds(), wakesPerDay: 12 }),
    log: () => {},
  })
})

async function call(token: string, path: string, body: object = {}) {
  const response = await app.handle(
    new Request(`http://localhost/v1/team/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

const refer = { to: 'basalt-maintainer', about: 'issue_12', ask: 'amend the row', by: '2026-12-09' }

describe('team log', () => {
  test('stores the line, and a retry of the same shift is one line', async () => {
    const first = await call(QM, 'log', {
      endState: 'acted',
      line: 'merged two duplicates',
      issues: ['issue_1'],
      shift: 's1',
    })
    expect(first).toMatchObject({ status: 200, body: { member: 'queue-manager', shift: 's1', replayed: false } })
    const again = await call(QM, 'log', { endState: 'failed', line: 'other words', shift: 's1' })
    expect(again.body.replayed).toBe(true)
    expect(store.rows.filter((row) => row.kind === 'shift_logged')).toHaveLength(1)
  })

  test('refuses an end state outside the five, and a line over 280 characters', async () => {
    expect((await call(QM, 'log', { endState: 'done', line: 'x' })).status).toBe(422)
    expect((await call(QM, 'log', { endState: 'acted', line: 'x'.repeat(281) })).status).toBe(422)
    expect((await call(QM, 'log', { endState: 'acted', line: 'x'.repeat(280) })).status).toBe(200)
  })

  test('a member cannot log as another; the owner names the member', async () => {
    const other = await call(QM, 'log', { member: 'basalt-maintainer', endState: 'nothing', line: 'x' })
    expect(other.status).toBe(403)
    expect((await call(QM, 'log', { member: 'queue-manager', endState: 'nothing', line: 'x' })).status).toBe(200)
    expect((await call(OWNER, 'log', { endState: 'nothing', line: 'x' })).status).toBe(422)
    expect((await call(OWNER, 'log', { member: 'queue-manager', endState: 'nothing', line: 'x' })).status).toBe(200)
    expect((await call(OWNER, 'log', { member: 'nobody', endState: 'nothing', line: 'x' })).status).toBe(422)
  })

  test('a lead (the agent token) is refused', async () => {
    expect((await call(AGENT, 'log', { member: 'queue-manager', endState: 'nothing', line: 'x' })).status).toBe(403)
  })
})

describe('team refer, take, decline', () => {
  test('refer without ask or by is 422; by must be ahead and checkable', async () => {
    const { ask: _ask, ...noAsk } = refer
    const { by: _by, ...noBy } = refer
    expect((await call(QM, 'refer', noAsk)).status).toBe(422)
    expect((await call(QM, 'refer', noBy)).status).toBe(422)
    expect((await call(QM, 'refer', { ...refer, by: 'soon' })).status).toBe(422)
    expect((await call(QM, 'refer', { ...refer, by: '2026-12-06' })).status).toBe(422)
    expect((await call(QM, 'refer', { ...refer, to: 'queue-manager' })).status).toBe(422)
    expect((await call(QM, 'refer', { ...refer, to: 'nobody' })).status).toBe(422)
  })

  test('a referral wakes its receiver only', async () => {
    const sent = await call(QM, 'refer', { ...refer, evidence: 'factory read chain' })
    expect(sent.status).toBe(200)
    expect(sent.body).toMatchObject({ from: 'queue-manager', to: 'basalt-maintainer', woke: 'basalt-maintainer' })
    const wakes = store.rows.filter((row) => row.kind === 'wake_queued')
    expect(wakes.map((row) => [row.member, row.payload])).toEqual([
      ['basalt-maintainer', { wake: sent.body.referral as string, reason: 'referral' }],
    ])
  })

  test('a referral to a paused member is recorded and queues no wake', async () => {
    await call(OWNER, 'pause', { member: 'basalt-maintainer', reason: 'noisy' })
    const sent = await call(QM, 'refer', refer)
    expect(sent.body.woke).toBeNull()
    expect(store.rows.filter((row) => row.kind === 'referred')).toHaveLength(1)
    expect(store.rows.filter((row) => row.kind === 'wake_queued')).toHaveLength(0)
  })

  test('only the receiver takes; a take twice is one, the other answer is 409', async () => {
    const { referral } = (await call(QM, 'refer', refer)).body as { referral: string }
    expect((await call(QM, 'take', { referral })).status).toBe(403)
    expect((await call(BM, 'take', { referral: 'nope' })).status).toBe(404)
    expect((await call(BM, 'take', { referral })).body).toMatchObject({ answer: 'taken', replayed: false })
    expect((await call(BM, 'take', { referral })).body.replayed).toBe(true)
    expect((await call(BM, 'decline', { referral, reason: 'not mine' })).status).toBe(409)
    expect(store.rows.filter((row) => row.kind === 'taken')).toHaveLength(1)
  })

  test('decline needs a reason and records it', async () => {
    const { referral } = (await call(QM, 'refer', refer)).body as { referral: string }
    expect((await call(BM, 'decline', { referral })).status).toBe(422)
    expect((await call(BM, 'decline', { referral, reason: 'not mine' })).status).toBe(200)
    const declined = store.rows.find((row) => row.kind === 'declined')
    expect(declined?.kind === 'declined' && declined.payload.reason).toBe('not mine')
    expect(declined?.kind === 'declined' && String(declined.payload.referral)).toBe(referral)
  })

  test('a referral to planning is stored once per subject, wakes nobody, and the owner or a planning session answers it', async () => {
    const ask = { ...refer, to: 'planning', about: 'argo', ask: 'plan rows' }
    const sent = await call(QM, 'refer', ask)
    expect(sent).toMatchObject({ status: 200, body: { from: 'queue-manager', to: 'planning', woke: null } })
    const again = await call(BM, 'refer', { ...ask, ask: 'more rows' })
    expect(again.body).toMatchObject({ referral: sent.body.referral, from: 'queue-manager' })
    expect(store.rows.map((row) => row.kind)).toEqual(['referred'])

    const { referral } = sent.body as { referral: string }
    expect((await call(QM, 'take', { referral })).status).toBe(403)
    expect((await call(QM, 'take', { referral, member: 'planning' })).status).toBe(403)
    expect((await call(ORCHESTRATOR, 'take', { referral, member: 'planning' })).body).toMatchObject({
      member: 'planning',
      answer: 'taken',
    })
    // answered: the next ask about the same subject is a new referral
    expect((await call(QM, 'refer', ask)).body.referral).not.toBe(referral)
  })

  test('a planning session cannot refer to planning, and nothing else acts as planning', async () => {
    expect((await call(ORCHESTRATOR, 'refer', { ...refer, to: 'planning' })).status).toBe(422)
    expect((await call(OWNER, 'log', { member: 'planning', endState: 'nothing', line: 'x' })).status).toBe(422)
    expect((await call(OWNER, 'pause', { member: 'planning', reason: 'x' })).status).toBe(422)
  })

  test('a planning session refers as planner', async () => {
    const sent = await call(ORCHESTRATOR, 'refer', refer)
    expect(sent.body.from).toBe('planner')
  })
})

describe('team note', () => {
  test('anyone writes one and it wakes no one', async () => {
    for (const [token, who] of [
      [OWNER, 'owner'],
      [ORCHESTRATOR, 'planner'],
      [QM, 'queue-manager'],
    ] as const) {
      expect((await call(token, 'note', { text: 'hello' })).body.member).toBe(who)
    }
    expect(store.rows.filter((row) => row.kind === 'wake_queued')).toHaveLength(0)
    expect((await call(AGENT, 'note', { text: 'hello' })).status).toBe(403)
  })
})

describe('team pause and resume', () => {
  const route = (token: string) =>
    app.handle(
      new Request('http://localhost/v1/team/note', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'x' }),
      }),
    )

  test("pause --all makes every member token 403 and the owner's and the orchestrator's 200; resume reverses it", async () => {
    const paused = await call(OWNER, 'pause', { all: true, reason: 'inbox deleted' })
    expect(paused).toMatchObject({ status: 200, body: { target: 'all', by: 'owner' } })
    for (const token of [QM, BM]) {
      const refused = await route(token)
      expect(refused.status).toBe(403)
      const body = (await refused.json()) as { error: string; code: string }
      expect(body.code).toBe('paused')
      expect(body.error).toContain('inbox deleted')
      expect(body.error).toContain('owner')
    }
    expect((await route(OWNER)).status).toBe(200)
    expect((await route(ORCHESTRATOR)).status).toBe(200)
    expect((await call(OWNER, 'resume', { all: true })).status).toBe(200)
    for (const token of [QM, BM]) expect((await route(token)).status).toBe(200)
    expect(pauseState(store.rows, new Date()).all).toBeNull()
  })

  test('a member pause stops that member only, with the setter and reason, and resume lifts it', async () => {
    expect((await call(ORCHESTRATOR, 'pause', { member: 'queue-manager', reason: 'noisy' })).body.by).toBe(
      'orchestrator',
    )
    expect((await route(QM)).status).toBe(403)
    expect((await route(BM)).status).toBe(200)
    expect((await call(OWNER, 'resume', { member: 'queue-manager' })).status).toBe(200)
    expect((await route(QM)).status).toBe(200)
  })

  test('a member may pause a member but not all, and never resume', async () => {
    expect((await call(QM, 'pause', { all: true, reason: 'x' })).status).toBe(403)
    expect((await call(QM, 'pause', { member: 'basalt-maintainer', reason: 'x' })).body.by).toBe('team:queue-manager')
    expect((await call(QM, 'resume', { member: 'basalt-maintainer' })).status).toBe(403)
  })

  test('a paused member cannot lift its own stop', async () => {
    await call(OWNER, 'pause', { member: 'queue-manager', reason: 'noisy' })
    expect((await call(QM, 'resume', { member: 'queue-manager' })).status).toBe(403)
    expect((await route(QM)).status).toBe(403)
  })

  test('names exactly one of member and all, and a reason', async () => {
    expect((await call(OWNER, 'pause', { reason: 'x' })).status).toBe(422)
    expect((await call(OWNER, 'pause', { all: true, member: 'queue-manager', reason: 'x' })).status).toBe(422)
    expect((await call(OWNER, 'pause', { member: 'nobody', reason: 'x' })).status).toBe(422)
    expect((await call(OWNER, 'pause', { all: true })).status).toBe(422)
  })

  test('a record that cannot be read refuses the member rather than let it through', async () => {
    const broken = createApp({
      tokens: { owner: OWNER },
      health: { read: () => Promise.reject(new Error('unused')) },
      team: {
        ...teamUses({
          uow: { inTransaction: () => false, run: async (work) => work({ team: store }) },
          clock,
          ids: sequentialIds(),
          wakesPerDay: 12,
        }),
        pausedFor: async () => ({ ok: false, error: { kind: 'gone', detail: 'down' } }),
      },
      log: () => {},
    })
    const response = await broken.handle(
      new Request('http://localhost/v1/team/note', {
        method: 'POST',
        headers: { authorization: `Bearer ${QM}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'x' }),
      }),
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'unavailable' })
    expect(ok(1).ok).toBe(true)
  })
})

describe('the OpenAPI document', () => {
  test('carries every team route', async () => {
    const docs = createApp({ docs: true, health: { read: () => Promise.reject(new Error('unused')) } })
    const document = (await (await docs.handle(new Request('http://localhost/openapi/json'))).json()) as {
      paths: Record<string, unknown>
    }
    for (const verb of ['log', 'refer', 'take', 'decline', 'note', 'pause', 'resume']) {
      expect(document.paths[`/v1/team/${verb}`]).toBeDefined()
    }
  })
})
