import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createApp } from '../../src/api/app.ts'
import type { IssueApi } from '../../src/api/issues.ts'
import { ALERT_NOTICE, fileNewIssue, filedAs, type NewIssueDeps, type NewIssueInput } from '../../src/app/issue-new.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, type World } from './support.ts'

let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
})

const TOKENS = { owner: 'owner-token-0123456789', orchestrator: 'orchestrator-token-0123456789' }

/** The real filing path behind the real route: only the Spec stores, which a filing here never uses, are absent. */
function filing() {
  const deps = {
    ...world.deps,
    locate: async (repo: string) => ok(`/src/${repo}`),
    blobs: undefined,
    consoleUrl: 'http://console.test',
  } as unknown as NewIssueDeps
  const issues = {
    file: (input: NewIssueInput) => fileNewIssue(deps, input),
    seatCost: async () => null,
  } as unknown as IssueApi
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    issues,
    log: () => {},
  })
  return (token: string, body: object) =>
    app.handle(
      new Request('http://localhost/issues', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
}

const kindOf = async (id: string) =>
  (
    await world.db
      .sql`SELECT payload->>'kind' AS kind, payload->>'origin' AS origin FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'filed'`
  )[0]

describe('POST /issues with source alert', () => {
  test('is an incident under the owner token', async () => {
    const answer = await filing()(TOKENS.owner, { repo: 'app', title: 'Down', source: 'alert' })
    expect(answer.status).toBe(200)
    const body = (await answer.json()) as { id: string; notice?: string }
    expect(body.notice).toBeUndefined()
    expect(await kindOf(body.id)).toEqual({ kind: 'incident', origin: 'application' })
  })

  test('is a bug under the orchestrator token, and the answer says why in one line', async () => {
    const answer = await filing()(TOKENS.orchestrator, { repo: 'app', title: 'Improve', source: 'alert' })
    expect(answer.status).toBe(200)
    const body = (await answer.json()) as { id: string; notice?: string }
    expect(body.notice).toBe(ALERT_NOTICE)
    expect(body.notice).toContain('only a monitor or the owner')
    expect(body.notice).toContain('factory issue prio')
    expect(await kindOf(body.id)).toEqual({ kind: 'bug', origin: 'you' })
  })

  test('a request stays a feature for both callers, with no notice', async () => {
    const file = filing()
    for (const token of [TOKENS.owner, TOKENS.orchestrator]) {
      const body = (await (await file(token, { repo: 'app', title: `Ask ${token}` })).json()) as {
        id: string
        notice?: string
      }
      expect(body.notice).toBeUndefined()
      expect((await kindOf(body.id))?.kind).toBe('feature')
    }
  })

  test('a key the owner filed as an incident is replayed by the orchestrator with no bug notice', async () => {
    const file = filing()
    await file(TOKENS.owner, { repo: 'app', title: 'Down', source: 'alert', key: 'k2' })
    const again = (await (
      await file(TOKENS.orchestrator, { repo: 'app', title: 'Down', source: 'alert', key: 'k2' })
    ).json()) as {
      filed: boolean
      notice?: string
    }
    expect(again.filed).toBe(false)
    expect(again.notice).toBeUndefined()
  })

  test('a replayed key answers with the same notice', async () => {
    const file = filing()
    const send = () => file(TOKENS.orchestrator, { repo: 'app', title: 'Again', source: 'alert', key: 'k1' })
    await send()
    const again = (await (await send()).json()) as { filed: boolean; notice?: string }
    expect(again).toMatchObject({ filed: false, notice: ALERT_NOTICE })
  })
})

test('filedAs: only the owner turns an alert into an incident', () => {
  expect(filedAs({ source: 'alert', actor: 'owner' }).kind).toBe('incident')
  expect(filedAs({ source: 'alert', actor: 'orchestrator' }).kind).toBe('bug')
  expect(filedAs({ source: 'request', actor: 'orchestrator' })).toEqual({ kind: 'feature', origin: 'you' })
})
