import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ChangeReply, ChangesView, type ChangeVerdict } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { machineChanges } from '../../src/app/machine-changes.ts'
import { composeUow } from '../../src/compose-store.ts'
import { wordOfFinding } from '../../src/kernel/machine-change.ts'
import { readDueChanges } from '../../src/read/packet-throughput-manager.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const DAY_MS = 86_400_000
const T0 = new Date('2026-12-25T10:00:00Z')
const TOKENS = {
  owner: 'owner-token-0000000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
}
type Who = keyof typeof TOKENS

let db: TestCluster
let app: ReturnType<typeof createApp>
let now = T0

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  now = T0
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    changes: machineChanges({ uow: composeUow(db.sql), sql: db.sql, clock: { now: () => now } }),
    log: () => {},
  })
})

const call = (who: Who, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/changes${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )

const add = async (key: string, more: Record<string, string> = {}) =>
  ChangeReply.parse(await (await call('agent', '', { key, what: `turned ${key}`, figure: 'swap', ...more })).json())
const judge = async (id: number, verdict: ChangeVerdict, after?: string) =>
  ChangeReply.parse(await (await call('owner', `/${id}/judge`, { verdict, ...(after ? { after } : {}) })).json())
const list = async (query = '') => ChangesView.parse(await (await call('owner', query)).json()).changes

/** A finding of the throughput loop, filed with its Issue's title, as the loop's store writes it. */
async function finding(issue: string, verdict: string | null, at: Date) {
  await db.sql`
    INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'software-factory', 'queued', 1)`
  await db.sql`
    INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, figure, measured, verdict, unit)
    VALUES (${issue}, 'throughput', 'software-factory', 'queued_minutes', ${`queued_minutes:${issue}`}, ${at}, 90, 40,
      ${verdict}, 'min')`
}

describe('the changes to the machine', () => {
  test('every verdict of the loop and by hand reads in one of the six words', async () => {
    expect([null, 'moved', 'flat', 'worse', 'unmeasured'].map((v) => wordOfFinding(v as never))).toEqual([
      'waiting',
      'worked',
      'no effect',
      'worse',
      'never measured',
    ])
    const words = []
    for (const verdict of ['worked', 'no-effect', 'worse', 'taken-back', 'waiting', 'never-measured'] as const) {
      const { change } = await add(verdict)
      words.push((await judge(change.id as number, verdict, '3 min')).change.verdict)
    }
    expect(words).toEqual(['worked', 'no effect', 'worse', 'taken back', 'waiting', 'never measured'])
  })

  test('a repeated key changes nothing', async () => {
    const first = await add('pace', { before: '15 leads', project: 'software-factory', limit: 'memory' })
    now = new Date(T0.getTime() + 60_000)
    const again = await add('pace', { before: '99', project: 'other' })
    expect([first.stored, again.stored]).toEqual([true, false])
    expect(again.change).toEqual(first.change)
    expect(first.change).toMatchObject({
      by: 'agent',
      limit: 'memory',
      before: { text: '15 leads', value: 15, unit: 'leads' },
      verdict: 'waiting',
    })
    expect(await list()).toHaveLength(1)
  })

  test('a limit that names none is stored with a notice; <limit>[:<project>] has none', async () => {
    const target = await add('target', { limit: 'at least 68%' })
    expect(target.change.limit).toBe('at least 68%')
    expect(target.notice).toContain('not as the waiting repair of any limit')
    expect((await add('one', { limit: 'places:shutterflow' })).notice).toBeNull()
    expect((await add('none')).notice).toBeNull()
  })

  test('worked without an after is stored as never measured, with a notice', async () => {
    const { change } = await add('cap')
    const answer = await judge(change.id as number, 'worked')
    expect(answer.change.verdict).toBe('never measured')
    expect(answer.notice).toContain('worked needs the figure after')
    const corrected = await judge(change.id as number, 'worked', 'much less')
    expect([corrected.change.verdict, corrected.notice]).toEqual(['worked', null])
    expect(corrected.change.after).toEqual({ text: 'much less', value: null, unit: null })
  })

  test('an act turned back keeps its after', async () => {
    const { change } = await add('setting')
    await judge(change.id as number, 'worse', '40%')
    const back = await judge(change.id as number, 'taken-back')
    expect(back.change).toMatchObject({ verdict: 'taken back', after: { value: 40, unit: '%' } })
  })

  test('seven days without a verdict reads never measured and stays correctable', async () => {
    const { change } = await add('old')
    now = new Date(T0.getTime() + 7 * DAY_MS - 1)
    expect((await list())[0]?.verdict).toBe('waiting')
    now = new Date(T0.getTime() + 7 * DAY_MS)
    expect((await list())[0]?.verdict).toBe('never measured')
    expect((await judge(change.id as number, 'no-effect', '1')).change.verdict).toBe('no effect')
  })

  test('an act judged worked is due once more after seven days, and both readings are kept', async () => {
    const due = async () => (await readDueChanges(db.sql, now)).map((c) => c.id)
    const { change } = await add('gain')
    const imported = await add('old-log', { source: 'import' })
    const id = change.id as number
    now = new Date(T0.getTime() + DAY_MS)
    await judge(id, 'worked', '23 h')
    await judge(imported.change.id as number, 'worked', '23 h')
    const judged = now.getTime()
    now = new Date(judged + 7 * DAY_MS - 1)
    expect(await due()).toEqual([])
    now = new Date(judged + 7 * DAY_MS)
    expect(await due()).toEqual([id])

    const second = await judge(id, 'worked')
    // the first reading's figure says nothing about today
    expect(second.change.verdict).toBe('never measured')
    const corrected = await judge(id, 'worse', '44 h')
    expect(corrected.change).toMatchObject({
      verdict: 'worse',
      after: { text: '44 h' },
      first: { verdict: 'worked', after: { text: '23 h' }, judgedAt: new Date(judged).toISOString() },
    })
    expect((await list()).find((r) => r.id === id)).toEqual(corrected.change)
    now = new Date(judged + 30 * DAY_MS)
    expect(await due()).toEqual([])
  })

  test('a finding of the loop and an act by hand are one list, newest first, in the days asked for', async () => {
    await finding('issue_1', 'moved', new Date(T0.getTime() - 2 * DAY_MS))
    await finding('issue_2', null, new Date(T0.getTime() - 40 * DAY_MS))
    await add('now')
    const rows = await list()
    expect(rows.map((r) => [r.origin, r.verdict])).toEqual([
      ['hand', 'waiting'],
      ['loop', 'worked'],
    ])
    expect(rows[1]).toMatchObject({
      id: null,
      issue: 'issue_1',
      figure: 'queued_minutes',
      before: { value: 90, unit: 'min' },
      after: { value: 40, unit: 'min' },
    })
    expect((await list('?days=60')).map((r) => r.verdict)).toEqual(['waiting', 'worked', 'waiting'])
  })

  test('a change is never dated after the read: an hour back is taken, a day ahead refused with the time read', async () => {
    const back = await call('agent', '', {
      key: 'back',
      what: 'turned back',
      figure: 'swap',
      at: new Date(T0.getTime() - 3_600_000).toISOString(),
    })
    expect(back.status).toBe(200)
    const ahead = await call('agent', '', {
      key: 'ahead',
      what: 'turned ahead',
      figure: 'swap',
      at: new Date(T0.getTime() + DAY_MS).toISOString(),
    })
    expect(ahead.status).toBe(422)
    expect(await ahead.json()).toMatchObject({ error: expect.stringContaining(T0.toISOString()) })
    expect((await list()).map((change) => change.key)).toEqual(['back'])
  })

  test('the list holds no change later than the read', async () => {
    await add('later')
    now = new Date(T0.getTime() - DAY_MS)
    expect(await list()).toEqual([])
  })

  test('an order is left out unless it is asked for; a finding of the loop is a tuning', async () => {
    await finding('issue_1', 'moved', new Date(T0.getTime() - DAY_MS))
    await add('tuned')
    await db.sql`
      INSERT INTO factory.machine_changes (key, at, what, by, figure, source, kind)
      VALUES ('first', ${T0}, 'issue 1 goes first', 'owner', '', 'queue next', 'order')`
    const keys = async (query = '') => (await list(query)).map((r) => [r.kind, r.key]).toSorted()
    const tunings = [
      ['tuning', 'queued_minutes:issue_1'],
      ['tuning', 'tuned'],
    ]
    expect(await keys()).toEqual(tunings)
    expect(await keys('?kind=tuning')).toEqual(tunings)
    expect(await keys('?kind=order')).toEqual([['order', 'first']])
    expect(await keys('?kind=all')).toEqual([['order', 'first'], ...tunings])
  })

  test('an unknown id answers 404, and the read token sees nothing', async () => {
    expect((await call('owner', '/9/judge', { verdict: 'worse' })).status).toBe(404)
    expect((await call('read', '')).status).toBe(403)
  })
})
