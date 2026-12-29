import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { FILER_HEADER, filerHeader, filerOfHeader, GOOD_ISSUE_LINE } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import type { IssueApi } from '../../src/api/issues.ts'
import { ALERT_NOTICE, fileNewIssue, filedAs, type NewIssueDeps, type NewIssueInput } from '../../src/app/issue-new.ts'
import { nameIssue } from '../../src/app/issue-amend.ts'
import { cancelIssue, noteIssue, seatIssue } from '../../src/app/issue-owner.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { memberToken } from '../../src/kernel/member-token.ts'
import { ok } from '../../src/kernel/result.ts'
import { createReader } from '../../src/read/reader.ts'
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

const TOKENS = {
  owner: 'owner-token-0123456789',
  orchestrator: 'orchestrator-token-0123456789',
  read: 'read-token-0123456789',
}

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
    note: (input: Parameters<typeof noteIssue>[1]) => noteIssue(world.deps, input),
    cancel: (input: Parameters<typeof cancelIssue>[1]) => cancelIssue(world.deps, input),
    seat: (input: Parameters<typeof seatIssue>[1]) => seatIssue(deps, input),
    name: (input: Parameters<typeof nameIssue>[1]) => nameIssue(world.deps, input),
  } as unknown as IssueApi
  const read = createReader({
    sql: world.db.sql,
    clock: world.clock,
    deriveSession,
    doorLines: async () => [],
    loops: () => [],
    blockedStreak: 3,
    mainCheckouts: () => [],
    macbookProbe: false,
    maxRunTries: 2,
    streamPollMs: 20,
    uptime: () => null,
  })
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    issues,
    read,
    log: () => {},
  })
  const call = (path: string, token: string, body?: object, headers: Record<string, string> = {}) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
  const file = (token: string, body: object, headers?: Record<string, string>) => call('/issues', token, body, headers)
  return Object.assign(file, { call, deps })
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
    expect(body.notice).not.toContain(ALERT_NOTICE)
    expect(await kindOf(body.id)).toEqual({ kind: 'incident', origin: 'application' })
  })

  test('is a bug under the orchestrator token, and the answer says why in one line', async () => {
    const answer = await filing()(TOKENS.orchestrator, { repo: 'app', title: 'Improve', source: 'alert' })
    expect(answer.status).toBe(200)
    const body = (await answer.json()) as { id: string; notice?: string }
    expect(body.notice).toStartWith(ALERT_NOTICE)
    expect(body.notice).toContain('only a monitor or the owner')
    expect(body.notice).toContain('factory issue prio')
    expect(await kindOf(body.id)).toEqual({ kind: 'bug', origin: 'you' })
  })

  test('a request stays a feature for both callers, with no notice', async () => {
    const file = filing()
    for (const token of [TOKENS.owner, TOKENS.orchestrator]) {
      const body = (await (await file(token, { repo: 'app', title: `Ask ${token}`, name: 'Ask' })).json()) as {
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

describe('a seat above the lead row needs a reason, and nothing is refused', () => {
  const onLead = { tier: 'sonnet', effort: 'high', role: 'lead', moveUp: true }
  const why = 'a schema the next Issues build on'
  type Answer = { id?: string; seat?: object; seatNotice?: string }
  const answerOf = async (response: Response) => {
    expect(response.status).toBe(200)
    return (await response.json()) as Answer
  }
  const stored = async (id: string) =>
    (
      await world.db.sql`
        SELECT payload->'seat' AS seat FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'filed'`
    )[0]?.seat

  test('issue new with opus and no why files on the lead row with moveUp and says so', async () => {
    const api = filing()
    const body = await answerOf(
      await api(TOKENS.owner, { repo: 'app', title: 'A', seat: { tier: 'opus', effort: 'high' } }),
    )
    expect(body.seat).toEqual(onLead)
    expect(body.seatNotice).toContain('not the opus high seat asked for')
    expect(await stored(body.id ?? '')).toEqual(onLead)
  })

  test('issue new with a why files on opus and has nothing to say', async () => {
    const asked = { tier: 'opus', effort: 'high', why }
    const body = await answerOf(await filing()(TOKENS.owner, { repo: 'app', title: 'B', seat: asked }))
    expect(body.seat).toEqual(asked)
    expect(body.seatNotice).toBeUndefined()
    expect(await stored(body.id ?? '')).toEqual(asked)
  })

  test('issue seat answers the same way', async () => {
    const api = filing()
    const { id } = await answerOf(await api(TOKENS.owner, { repo: 'app', title: 'C' }))
    const lowered = await answerOf(await api.call(`/issues/${id}/seat`, TOKENS.owner, { tier: 'opus', effort: 'high' }))
    expect(lowered.seat).toEqual(onLead)
    expect(lowered.seatNotice).toContain('seat.why')
    const kept = await answerOf(
      await api.call(`/issues/${id}/seat`, TOKENS.owner, { tier: 'opus', effort: 'high', why }),
    )
    expect(kept.seat).toEqual({ tier: 'opus', effort: 'high', why })
    expect(kept.seatNotice).toBeUndefined()
  })
})

describe('the short name of a change', () => {
  const named = async (id: string) =>
    (await world.db.sql`SELECT name FROM factory.issues WHERE id = ${id}`)[0]?.name as string | null
  type Answer = { id: string; notice?: string }

  test('a filing with a name stores it; one without is never refused and says what is shown', async () => {
    const api = filing()
    const given = (await (await api(TOKENS.owner, { repo: 'app', title: 'A', name: 'Mail saves' })).json()) as Answer
    expect(given.notice).toBeUndefined()
    expect(await named(given.id)).toBe('Mail saves')
    const title = 'Errand view shows the deadline: today it is only on the Issue page'
    const bare = (await (await api(TOKENS.owner, { repo: 'app', title })).json()) as Answer
    expect(bare.notice).toContain('"Errand view shows the deadline"')
    expect(bare.notice).toContain(`factory issue name ${bare.id}`)
    expect(await named(bare.id)).toBeNull()
  })

  test('issue name changes it, cuts a long one with a notice, and a closed Issue refuses', async () => {
    const api = filing()
    const { id } = (await (await api(TOKENS.owner, { repo: 'app', title: 'A' })).json()) as Answer
    const set = await api.call(`/v1/issues/${id}/name`, TOKENS.owner, { name: 'fix(app): Mail saves' })
    expect(set.status).toBe(200)
    expect(((await set.json()) as Answer).notice).toContain('"Mail saves"')
    expect(await named(id)).toBe('Mail saves')
    expect((await api.call(`/issues/${id}/cancel`, TOKENS.owner, { reason: 'no' })).status).toBe(200)
    expect((await api.call(`/v1/issues/${id}/name`, TOKENS.owner, { name: 'Later' })).status).toBe(409)
    expect(await named(id)).toBe('Mail saves')
  })
})

describe('who filed it', () => {
  const caller = (session: string) => ({ [FILER_HEADER]: filerHeader({ session, folder: 'my repo' }) as string })
  const payloads = async (id: string) =>
    (
      await world.db
        .sql`SELECT kind, payload->'filer' AS filer FROM factory.issue_events WHERE issue_id = ${id} ORDER BY version`
    ).map((row: { kind: string; filer: unknown }) => [row.kind, row.filer])
  const idOfAnswer = async (answer: Response) => ((await answer.json()) as { id: string }).id

  test('the header is kept on filed, noted and cancelled, and issue show returns it', async () => {
    const api = filing()
    const id = await idOfAnswer(await api(TOKENS.owner, { repo: 'app', title: 'A', text: 'do it' }, caller('s-1')))
    expect((await api.call(`/issues/${id}/note`, TOKENS.owner, { text: 'and this' }, caller('s-2'))).status).toBe(200)
    expect((await api.call(`/issues/${id}/cancel`, TOKENS.owner, { reason: 'no' }, caller('s-3'))).status).toBe(200)
    const from = (session: string) => ({ session, folder: 'my repo' })
    expect(await payloads(id)).toEqual([
      ['filed', from('s-1')],
      ['noted', from('s-1')],
      ['noted', from('s-2')],
      ['cancelled', from('s-3')],
    ])
    const shown = (await (await api.call(`/v1/issues/${id}`, TOKENS.owner)).json()) as { filer: unknown }
    expect(shown.filer).toEqual(from('s-1'))
    // a folder may be a work repo's name: the read token gets no filer
    const redacted = (await (await api.call(`/v1/issues/${id}`, TOKENS.read)).json()) as { filer: unknown }
    expect(redacted.filer).toBeNull()
  })

  test('without the header the Issue files as before', async () => {
    const api = filing()
    const id = await idOfAnswer(await api(TOKENS.owner, { repo: 'app', title: 'B', text: 'do it' }))
    expect(await payloads(id)).toEqual([
      ['filed', null],
      ['noted', null],
    ])
    const shown = (await (await api.call(`/v1/issues/${id}`, TOKENS.owner)).json()) as { filer: unknown }
    expect(shown.filer).toBeNull()
  })

  test('filer-session lists only what that session filed, closed ones too', async () => {
    const api = filing()
    const open = await idOfAnswer(await api(TOKENS.owner, { repo: 'app', title: 'Mine' }, caller('mine')))
    const closed = await idOfAnswer(await api(TOKENS.owner, { repo: 'app', title: 'Gone' }, caller('mine')))
    await api.call(`/issues/${closed}/cancel`, TOKENS.owner, { reason: 'no' })
    await api(TOKENS.owner, { repo: 'app', title: 'Theirs' }, caller('theirs'))
    await api(TOKENS.owner, { repo: 'app', title: 'Nobody' })
    const list = async (query: string) =>
      ((await (await api.call(`/v1/issues?${query}`, TOKENS.owner)).json()) as { issues: { ref: string }[] }).issues
        .map((card) => card.ref)
        .toSorted()
    expect(await list('filer-session=mine')).toEqual([open, closed].toSorted())
    expect(await list('filer-session=mine&state=open')).toEqual([open])
  })

  test('filed-by lists only what that member filed, closed ones too, and the card names it', async () => {
    const api = filing()
    const member = memberToken(TOKENS.owner, 'queue-manager')
    const theirs = await idOfAnswer(await api(member, { repo: 'app', title: 'Fold the drain' }))
    const owners = await idOfAnswer(await api(TOKENS.owner, { repo: 'app', title: 'Mine' }))
    await api.call(`/issues/${theirs}/cancel`, TOKENS.owner, { reason: 'no' })
    const list = async (query: string) =>
      (
        (await (await api.call(`/v1/issues?${query}`, TOKENS.owner)).json()) as {
          issues: { ref: string; filedBy: string | null }[]
        }
      ).issues.map((card) => [card.ref, card.filedBy])
    expect(await list('filed-by=queue-manager')).toEqual([[theirs, 'queue-manager']])
    expect(await list('filed-by=queue-manager&state=open')).toEqual([])
    expect(await list('state=open')).toEqual([[owners, null]])
  })

  test('a header that is not what it claims is no caller, never a refusal', () => {
    expect(filerOfHeader(null)).toBeUndefined()
    expect(filerOfHeader('session=a%20b&folder=%2Fsrc%2Fapp&plan=x&source=y')).toBeUndefined()
    expect(filerOfHeader('session=abc-1&folder=a%2Fb')).toEqual({ session: 'abc-1' })
    expect(filerOfHeader(filerHeader({ folder: 'Prüf ordner' }) as string)).toEqual({ folder: 'Prüf ordner' })
    expect(filerHeader({})).toBeUndefined()
  })
})

describe('POST /issues advises on what the lead will miss', () => {
  const answered = async (body: object) => {
    const answer = await filing()(TOKENS.owner, { repo: 'app', ...body })
    return { status: answer.status, body: (await answer.json()) as { id: string; advice?: string[]; error?: string } }
  }

  test('facts with no acceptance file the Issue and answer advice naming acceptance', async () => {
    const { status, body } = await answered({ title: 'Page it', facts: { what: 'src/export/stream.ts' } })
    expect(status).toBe(200)
    expect(body.advice?.filter((line) => !line.startsWith('one edit from the light seat'))).toEqual([
      expect.stringContaining('acceptance is missing'),
    ])
    expect(await kindOf(body.id)).toBeDefined()
  })

  test('keys in the text count, and a whole filing gets no advice', async () => {
    const { body } = await answered({
      title: 'Whole',
      text: 'what: src/export/stream.ts\nnot: The import path.',
      facts: { acceptance: '`make check` passes' },
    })
    expect(body.advice).toBeUndefined()
  })

  test('each 422 ends with what a good Issue carries', async () => {
    for (const extra of [{ after: ['nope'] }, { alone: true, after: ['1'] }, { facts: [1] }]) {
      const { status, body } = await answered({ title: 'Refused', ...extra })
      expect(status).toBe(422)
      expect(body.error?.split('\n').at(-1)).toBe(GOOD_ISSUE_LINE)
    }
  })
})

test('filedAs: only the owner turns an alert into an incident', () => {
  expect(filedAs({ source: 'alert', actor: 'owner' }).kind).toBe('incident')
  expect(filedAs({ source: 'alert', actor: 'orchestrator' }).kind).toBe('bug')
  expect(filedAs({ source: 'request', actor: 'orchestrator' })).toEqual({ kind: 'feature', origin: 'you' })
})

describe('a member files, notes and cancels as itself (row tm-member-policy)', () => {
  const MEMBER = memberToken(TOKENS.owner, 'queue-manager')
  const actorsOf = async (id: string) =>
    (await world.db.sql`SELECT kind, actor FROM factory.issue_events WHERE issue_id = ${id} ORDER BY version`).map(
      (row: { kind: string; actor: string }) => [row.kind, row.actor],
    )
  const idOf = async (answer: Response) => ((await answer.json()) as { id: string }).id

  test('its filing, note and cancel are recorded as team:queue-manager, never the owner, and its note is fenced as data', async () => {
    const api = filing()
    const answer = await api(MEMBER, { repo: 'app', title: 'Fold the drain' })
    expect(answer.status).toBe(200)
    const id = await idOf(answer)
    expect((await api.call(`/issues/${id}/note`, MEMBER, { text: 'see the drain' })).status).toBe(200)
    const keeper = await idOf(await api(TOKENS.owner, { repo: 'app', title: 'Fold the drain, again' }))
    expect((await api.call(`/issues/${id}/cancel`, MEMBER, { by: keeper })).status).toBe(200)
    expect((await actorsOf(id)).slice(0, 3)).toEqual([
      ['filed', 'team:queue-manager'],
      ['noted', 'team:queue-manager'],
      ['cancelled', 'team:queue-manager'],
    ])
    const [note] = await world.db
      .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'noted'`
    expect(note).toEqual({ text: '> see the drain' })
  })

  test('the Queue Manager cancels only what a newer Issue replaces', async () => {
    const api = filing()
    const older = await idOf(await api(TOKENS.owner, { repo: 'app', title: 'Bump x to 1' }))
    const newer = await idOf(await api(TOKENS.owner, { repo: 'app', title: 'Bump x to 2' }))
    for (const [issue, body] of [
      [older, { reason: 'not needed' }],
      [older, { reason: 'shipped', shippedElsewhere: true }],
      [newer, { by: older }],
    ] as const) {
      const refused = await api.call(`/issues/${issue}/cancel`, MEMBER, body)
      expect(refused.status).toBe(403)
      expect(((await refused.json()) as { error: string }).error).toContain('newer Issue replaces')
    }
    expect((await api.call(`/issues/${newer}/cancel`, TOKENS.owner, { reason: 'dropped' })).status).toBe(200)
    expect((await api.call(`/issues/${older}/cancel`, MEMBER, { by: newer })).status).toBe(403)
    expect(await actorsOf(older)).toEqual([['filed', 'owner']])
  })

  test("a member's note with a wake is 403 and records nothing", async () => {
    const api = filing()
    const id = await idOf(await api(TOKENS.owner, { repo: 'app', title: 'Waits' }))
    const woken = await api.call(`/issues/${id}/note`, MEMBER, { text: 'go', wake: true })
    expect(woken.status).toBe(403)
    expect(await actorsOf(id)).toEqual([['filed', 'owner']])
  })

  test('a member cancels an Issue a plan row filed only as shipped elsewhere: the rest is 403 naming the row', async () => {
    const api = filing()
    const fromRow = async (row: string) => {
      const filed = await fileNewIssue(api.deps, {
        repo: 'app',
        title: `Row ${row}`,
        source: 'request',
        after: [],
        actor: 'owner',
        filer: { plan: `software-factory:${row}` },
      })
      if (!filed.ok) throw new Error(JSON.stringify(filed.error))
      return filed.value.issue.id
    }
    const unshipped = await fromRow('tm-row')
    const keeper = await fromRow('tm-keeper')
    const refused = await api.call(`/issues/${unshipped}/cancel`, MEMBER, { by: keeper })
    expect(refused.status).toBe(403)
    const body = (await refused.json()) as { code: string; error: string }
    expect(body.code).toBe('forbidden')
    expect(body.error).toContain('plan row software-factory:tm-row')
    expect(await actorsOf(unshipped)).toEqual([['filed', 'owner']])
    expect((await api.call(`/issues/${unshipped}/cancel`, MEMBER, { by: keeper, shippedElsewhere: true })).status).toBe(
      200,
    )
    // the owner and his delegate cancel a plan row's Issue as before
    const owners = await fromRow('tm-other')
    expect((await api.call(`/issues/${owners}/cancel`, TOKENS.orchestrator, { reason: 'dropped' })).status).toBe(200)
  })
})
