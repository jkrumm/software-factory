import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChainNode, PacketModel, PACKET_TOKEN_CAP } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { oneRaisePerRequest } from '../../src/kernel/errand-raises.ts'
import { readReachedErrands } from '../../src/read/errand-repeats.ts'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import { createApp } from '../../src/api/app.ts'
import { packetTeamFacts } from '../../src/app/team-packet.ts'
import { packetReader, shiftPacket } from '../../src/compose-packet.ts'
import type { TeamEvent } from '../../src/domains/team/record.ts'
import { memberToken } from '../../src/kernel/member-token.ts'
import { key } from '../../src/kernel/keys.ts'
import { chainSection, cyclesOf, staleSection } from '../../src/read/packet-chain.ts'
import { renderPacket, tokensOf } from '../../src/read/packet.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T20:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const LONG = 'a long run of words that a title of a busy day carries, again and again'
const QM = 'queue-manager'

let db: TestCluster

let serial = 0
async function event(
  issue: string,
  version: number,
  kind: string,
  at: Date,
  extra: { actor?: string; payload?: object; outcome?: string; to?: string } = {},
) {
  const { actor = 'factory', payload = {}, outcome = null, to = 'queued' } = extra
  serial += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, outcome)
    VALUES (${`event_${serial}`}, ${issue}, ${`k${serial}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, ${actor}, ${at},
      'applied', ${version}, ${to}, ${outcome})`
}

/** Issue `n`: every fifth is the work repo's, the rest the open project's; every word of a work Issue says SECRET. */
const DRAINED = Array.from({ length: 25 }, (_, i) => 101 + i)
const repoOf = (n: number): string => (n % 5 === 0 ? 'work-repo-1' : 'app')
const wordsOf = (n: number): string => (n % 5 === 0 ? `SECRET work title ${n} ${LONG}` : `Title ${n} ${LONG}`)

async function seed(): Promise<void> {
  serial = 0
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb), ('work-repo-1', '/src/work-repo-1', 'file', '{"work": true}'::jsonb)`
  for (let n = 1; n <= 80; n++) {
    const id = `issue_${n}`
    const state = n <= 30 ? 'closed' : n <= 50 ? 'waiting' : 'queued'
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, wait_reason, version)
      VALUES (${id}, ${repoOf(n)}, ${state}, ${state === 'closed' ? 'done' : null}, ${state === 'waiting' ? 'decision' : null}, 3)`
    await event(id, 1, 'filed', ago(20), {
      payload: { repo: repoOf(n), title: wordsOf(n), kind: 'feature', origin: 'you' },
    })
    if (n <= 20) await event(id, 2, 'watch_passed', ago(10), { to: 'closed', outcome: 'done' })
    else if (n <= 30) await event(id, 2, 'closed', ago(9), { to: 'closed', outcome: 'dropped' })
  }
  for (let n = 31; n <= 50; n++) {
    await sql`INSERT INTO factory.decisions (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
      VALUES (${`decision_${n}`}, ${`dk${n}`}, ${`issue_${n}`}, ${repoOf(n)}, 1, ${wordsOf(n)}, ${wordsOf(n)}, 'x',
        '[{"label":"yes","reversible":false,"cost":"c"}]', '{"default":"yes","waitMinutes":600}', ${ago(8)})`
    await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at, match_key)
      VALUES (${`errand_${n}`}, ${`ek${n}`}, ${`issue_${n}`}, 1, ${wordsOf(n)}, ${ago(6)}, ${ago(6)}, ${`need:${n}`})`
    await sql`INSERT INTO factory.errand_joins (errand_id, issue_id, attempt, key, joined_at)
      VALUES (${`errand_${n}`}, ${`issue_${n + 20}`}, 1, ${`join${n}`}, ${ago(5)})`
  }
  await sql`INSERT INTO factory.errands (id, key, source, summary, raised_at, reached_owner_at, closed_by, closed_kind, done_at)
    VALUES ('errand_request', 'ek-request', 'macbook', 'SECRET request with no repo', ${ago(5)}, ${ago(5)}, 'check', 'done', ${ago(4)})`

  // a project drained 15 days ago with 25 queued Issues behind it, and two queued Issues that wait on each other
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('drained', '/src/drained', 'file', '{}'::jsonb)`
  for (const n of DRAINED) {
    await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${`issue_${n}`}, 'drained', 'queued', 1)`
    await event(`issue_${n}`, 1, 'filed', ago(15 * 24), {
      payload: { repo: 'drained', title: `Title ${n}`, kind: 'feature', origin: 'you' },
    })
  }
  await sql`INSERT INTO factory.capacity_queue_states (project, state, set_at, set_by)
    VALUES ('drained', 'drain', ${ago(15 * 24)}, 'orchestrator')`
  await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
    VALUES ('issue_51', 'issue_52', 'after', ${ago(20)}), ('issue_52', 'issue_51', 'after', ${ago(20)})`

  const store = postgresTeamStore(sql)
  const events: TeamEvent[] = []
  for (let n = 1; n <= 14; n++) {
    const at = ago(40 - n * 2)
    events.push({
      key: key('shift', QM, n, 'started'),
      member: QM,
      at,
      kind: 'shift_started',
      payload: { shift: String(n) },
    })
    events.push({
      key: key('shift', QM, n, 'logged'),
      member: QM,
      at: new Date(at.getTime() + 600_000),
      kind: 'shift_logged',
      payload: { shift: String(n), endState: 'acted', line: `line ${n} ${LONG} ${LONG}`, issues: [`issue_${n}`] },
    })
  }
  for (const [n, line, issues] of [
    [15, 'SECRET by bare number', ['35']],
    [16, 'SECRET by hash #45', []],
    [17, 'SECRET: runs dry first work-repo-1, 2 days', []],
    [18, 'SECRET: blocked on issue\u{2014}35 and issue_045_fix', []],
  ] as const) {
    events.push({
      key: key('shift', QM, n, 'logged'),
      member: QM,
      at: ago(14),
      kind: 'shift_logged',
      payload: { shift: `x${n}`, endState: 'acted', line, issues: [...issues] },
    })
  }
  events.push(
    {
      key: key('shift', 'basalt-maintainer', 1, 'logged'),
      member: 'basalt-maintainer',
      at: ago(3),
      kind: 'shift_logged',
      payload: { shift: '1', endState: 'nothing', line: 'SECRET words about issue_35', issues: ['issue_35'] },
    },
    {
      key: key('referral', 1),
      member: 'planner',
      at: ago(2),
      kind: 'referred',
      payload: { to: QM, about: 'issue_40', ask: 'amend the SECRET plan', by: ago(-24).toISOString() },
    },
    {
      key: key('wake', QM, 'referral', 1),
      member: QM,
      at: ago(2),
      kind: 'wake_queued',
      payload: { wake: key('referral', 1), reason: 'referral' },
    },
    {
      key: key('note', 1),
      member: 'owner',
      at: ago(1),
      kind: 'noted',
      payload: { text: 'Hold releases.\nUntil Monday.' },
    },
    { key: key('note', 0), member: 'owner', at: ago(100), kind: 'noted', payload: { text: 'an old note' } },
  )
  for (const one of events) await store.append(one)

  const own = 'team:queue-manager'
  for (const [issue, version] of [
    ['issue_1', 3],
    ['issue_51', 2],
    ['issue_55', 2],
  ] as const) {
    await event(issue, version, 'seated', ago(3), {
      actor: own,
      payload: { tier: 'haiku', effort: 'high', role: 'lead' },
    })
  }
  await event('issue_55', 3, 'seated', ago(2), {
    actor: 'owner',
    payload: { tier: 'opus', effort: 'high', role: 'lead' },
  })
}

const reader = () =>
  packetReader({
    sql: db.sql,
    now: () => NOW,
    cap: 12,
    queueReasons: async () =>
      new Map<string, { kind: 'aim' | 'drain'; message: string; opensAt: null }>([
        ...Array.from(
          { length: 30 },
          (_, i) =>
            [
              `issue_${51 + i}`,
              { kind: 'aim' as const, message: 'the lead aim takes 4 leads on this host, 4 run', opensAt: null },
            ] as const,
        ),
        ...DRAINED.map((n) => [`issue_${n}`, { kind: 'drain' as const, message: 'draining', opensAt: null }] as const),
      ]),
  })

async function build() {
  const packet = await reader()({ member: QM })
  if (!packet.ok) throw new Error(packet.error.detail)
  return PacketModel.parse(packet.value)
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await resetMigrated(db.sql)
  await seed()
})
afterAll(() => db.stop())

describe('the Queue Manager packet of a busy day', () => {
  test('stays under the cap, each section under its own, and a cut says so', async () => {
    const packet = await build()
    expect(tokensOf(packet.text)).toBeLessThanOrEqual(PACKET_TOKEN_CAP)
    expect(packet.sections.map((section) => section.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    expect(packet.sections.reduce((sum, section) => sum + section.cap, 0)).toBe(PACKET_TOKEN_CAP)
    for (const section of packet.sections) expect(section.tokens).toBeLessThanOrEqual(section.cap)
    expect(packet.sections.some((section) => section.cut > 0)).toBe(true)
    expect(packet.text).toContain("cut at this section's cap")
    expect(packet.text).not.toContain('section not built')
    expect(packet.text).toContain('## 8. Horizon\n\n- in all ')
  })

  test('counts a drain of 25 as parked, never as a stale wait, and flags a cycle', async () => {
    const { text } = await build()
    expect(text).toContain('- parked, not stale: 25 (drain x25)')
    // no look was ever stored: said, never left out as if nothing held the factory
    expect(text).toContain('- limit: not known')
    expect(text).not.toContain('factory queue set run')
    expect(text).toContain('- CYCLE, these wait on each other: issue_51, issue_52')
    expect(text).toContain('- x1 app: issue_52, up to 20 h, behind issue_51 queued 3 h')
  })

  test('holds no word of a work repo and not its name', async () => {
    const { text } = await build()
    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('work-repo-1')
    expect(text).toContain('private')
  })

  test('keeps the window of the last shift the member closed itself, past one the server closed', () => {
    const shift = (n: string, hours: number, closedBy: 'member' | 'server'): TeamEvent[] => [
      { key: key('s', n), member: QM, at: ago(hours), kind: 'shift_started', payload: { shift: n } },
      {
        key: key('l', n),
        member: QM,
        at: ago(hours),
        kind: 'shift_logged',
        payload: {
          shift: n,
          endState: 'failed',
          line: 'x',
          issues: [],
          ...(closedBy === 'server' ? { byServer: true } : {}),
        },
      },
    ]
    const sinceAfter = (last: 'member' | 'server') => {
      const facts = packetTeamFacts({
        events: [...shift('1', 5, 'member'), ...shift('2', 2, last)],
        writes: [],
        member: QM,
        now: NOW,
        cap: 12,
      })
      return facts.ok ? facts.value.since : null
    }
    expect(sinceAfter('server')).toEqual(ago(5))
    expect(sinceAfter('member')).toEqual(ago(2))
  })

  test('a product with a later plan and no open row reads as later, not as without a plan', async () => {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('orb', '/src/orb', 'file', '{}'::jsonb)`
    await db.sql`INSERT INTO factory.plans (id, project, plan, title, later, blob, commit, synced_at)
      VALUES ('orb/return', 'orb', 'return', 'Return', '{}'::jsonb, 'b', 'c', ${NOW})`
    const { text } = await build()
    await db.sql`DELETE FROM factory.plans WHERE id = 'orb/return'`
    await db.sql`DELETE FROM factory.planning_projects WHERE name = 'orb'`
    expect(text).toContain('- later: orb (Return, promote with factory plan promote orb/return)')
    expect(text).not.toMatch(/- no plan:.*orb/)
  })

  test('lists two open matters of one thing, the oldest first, each naming the other', async () => {
    await db.sql`INSERT INTO factory.errands (id, key, source, summary, raised_at, reached_owner_at, thing, command)
      VALUES ('errand_900', 'ek900', 'ask-human', 'battery one', ${ago(500)}, ${ago(500)}, 'device:switch', 'true'),
             ('errand_901', 'ek901', 'ask-human', 'battery two', ${ago(400)}, ${ago(400)}, 'device:switch', NULL)`
    const { text } = await build()
    await db.sql`DELETE FROM factory.errands WHERE id IN ('errand_900', 'errand_901')`
    const first = text.indexOf('- errand errand_900')
    expect(first).toBeGreaterThan(-1)
    expect(text.indexOf('- errand errand_901')).toBeGreaterThan(first)
    expect(text).toContain('same thing as errand_901')
    expect(text).toContain('same thing as errand_900')
    expect(text).toMatch(/- \d+ open matters, \d+ in intake/)
  })

  test('a request revised under its own key is no repeat; two raises after a done are', async () => {
    const row = (id: string, at: number, closed: { kind: string; by: string } | null, match: string, asked = match) =>
      db.sql`INSERT INTO factory.errands
          (id, key, source, summary, raised_at, reached_owner_at, match_key, request_key, closed_kind, closed_by, done_at)
        VALUES (${id}, ${id}, 'macbook', 'run the backup', ${ago(at)}, ${ago(at)}, ${match}, ${asked}, ${closed?.kind ?? null},
          ${closed?.by ?? null}, ${closed ? ago(at - 0.5) : null})`
    await row('errand_010', 3, { kind: 'superseded', by: 'request' }, 'need:revised')
    await row('errand_011', 2, null, 'need:revised')
    // the asker's own join, made with the request
    await db.sql`INSERT INTO factory.errand_joins (errand_id, issue_id, attempt, key, joined_at)
      VALUES ('errand_011', 'issue_1', 1, 'join910', ${ago(2)})`
    // revised an hour ago, first asked before the window: not raised within it
    await row('errand_014', 500, { kind: 'superseded', by: 'request' }, 'need:old')
    await row('errand_015', 1, null, 'need:old')
    await row('errand_016', 30, { kind: 'done', by: 'owner' }, 'need:old', 'need:older')
    await row('errand_012', 3, { kind: 'done', by: 'owner' }, 'need:again')
    await row('errand_013', 2, null, 'need:again')
    const { text } = await build()
    const reached = await readReachedErrands(db.sql, { now: NOW, days: 14 })
    await db.sql`DELETE FROM factory.errand_joins WHERE key = 'join910'`
    await db.sql`DELETE FROM factory.errands WHERE id IN ('errand_010', 'errand_011', 'errand_012', 'errand_013', 'errand_014', 'errand_015', 'errand_016')`
    expect(text).not.toContain('errand_011')
    expect(text).not.toContain('errand_015')
    expect(text).toContain('errand_012, errand_013')
    // the wake's read reaches the first version too, past its window
    expect(oneRaisePerRequest(reached).find((errand) => errand.id === 'errand_015')?.raiseId).toBe('errand_014')
  })

  test("a member's return is read as its own, a later join aside, and section 6 still lists both", async () => {
    const said = (who: string, at: number) => ({ who, at: ago(at).toISOString(), words: 'I tried: the run' })
    await db.sql`INSERT INTO factory.errands
        (id, key, source, summary, raised_at, reached_owner_at, match_key, closed_kind, closed_by, done_at)
      VALUES ('errand_020', 'ek020', 'macbook', 'run it', ${ago(3)}, ${ago(3)}, 'need:back', 'turned_back', 'owner', ${ago(2.5)})`
    await db.sql`INSERT INTO factory.errands
        (id, key, source, summary, raised_at, reached_owner_at, match_key, returns, exchange)
      VALUES ('errand_021', 'ek021', 'macbook', 'run it', ${ago(2)}, ${ago(2)}, 'need:back', 'errand_020',
        ${[said('owner', 2.5), said('team:queue-manager', 2), said('lead of issue_1', 1)]}::jsonb)`
    const { text } = await build()
    const reached = await readReachedErrands(db.sql, { now: NOW, days: 14 })
    await db.sql`DELETE FROM factory.errands WHERE id IN ('errand_021', 'errand_020')`
    expect(text).toContain('errand_020, errand_021')
    expect(reached.find((errand) => errand.id === 'errand_021')?.returnedBy).toBe('team:queue-manager')
    expect(reached.find((errand) => errand.id === 'errand_020')?.returnedBy).toBeNull()
  })

  test('counts a need raised again as a join', async () => {
    expect((await build()).text).toMatch(/- x2 since 12-06 14:00, 1 open, app: errand_31: Title 31/)
  })

  test('says the wake, the notes verbatim and each act with its outcome', async () => {
    const packet = await build()
    expect(packet.shift).toBe('15')
    expect(packet.since).toBe(ago(12).toISOString())
    expect(packet.text).toContain('- referral (`')
    expect(packet.text).toContain('owner:\n  Hold releases.\n  Until Monday.')
    expect(packet.text).not.toContain('an old note')
    expect(packet.text).toMatch(/seat issue_1 app: stood/)
    expect(packet.text).toMatch(/seat issue_51 app: pending/)
    expect(packet.text).toMatch(/seat issue_55 private: reversed by owner/)
    expect(packet.text).toContain('the lead aim takes 4 leads on this host, 4 run')
  })

  test('is byte-identical when the same events are replayed', async () => {
    const first = (await build()).text
    expect((await build()).text).toBe(first)
    await resetMigrated(db.sql)
    await seed()
    expect((await build()).text).toBe(first)
  })

  test("is the shift runner's packet, with the shift and wakes it sends", async () => {
    const wakes = [{ key: 'referral:x', reason: 'a given reason', kind: 'queued' as const, at: ago(1) }]
    const sent = await shiftPacket(reader())({ member: QM, shift: '15', wakes })
    expect(sent.ok && sent.value).toContain('a given reason')
  })

  test('GET /v1/packet/:member: the owner and a member read it, the read token does not', async () => {
    const tokens = {
      owner: 'owner-token-0123456789',
      read: 'read-token-0123456789',
    }
    const app = createApp({
      tokens,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql: db.sql, now: () => NOW, packet: reader() },
    })
    const get = (path: string, token: string) =>
      app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))
    expect((await get('/v1/packet/queue-manager', tokens.owner)).status).toBe(200)
    expect((await get('/v1/packet/queue-manager?since=3', memberToken(tokens.owner, QM))).status).toBe(200)
    expect((await get('/v1/packet/queue-manager', tokens.read)).status).toBe(403)
    expect((await get('/v1/packet/nobody', tokens.owner)).status).toBe(404)
    expect((await get('/v1/packet/queue-manager?since=999', tokens.owner)).status).toBe(422)
  })
})

describe('staleSection', () => {
  test('parked Issues are one line with their number by kind', () => {
    const byKind = [
      { kind: 'drain' as const, count: 22 },
      { kind: 'timer' as const, count: 4 },
    ]
    const lines = staleSection({
      at: NOW.toISOString(),
      thresholdHours: 72,
      queueRead: true,
      count: 0,
      parked: { count: 26, byKind },
      groups: [],
      entries: [],
    })
    expect(lines).toEqual([
      '- parked, not stale: 26 (drain x22, timer x4); they end by themselves or were stopped on purpose',
    ])
  })
})

describe('chainSection', () => {
  const node = (id: string, hours: number | null, extra: object = {}): ChainNode => ({
    id,
    kind: hours === null ? 'row' : 'issue',
    repo: 'app',
    title: 'x',
    short: 'x',
    state: 'queued',
    planned: null,
    issueKind: 'feature',
    since: hours === null ? null : ago(hours).toISOString(),
    waitReason: null,
    notBefore: null,
    seat: null,
    ...extra,
  })
  const edge = (from: string, to: string) => ({ from, to, closed: false })

  test('one line per set of blockers, the most blocked first, and none under 6 hours', () => {
    const lines = chainSection(
      {
        at: NOW.toISOString(),
        nodes: [
          node('issue_1', 30, { state: 'waiting', waitReason: 'decision' }),
          node('issue_2', 7),
          node('issue_3', 12),
          node('issue_4', 2),
          node('row:app:next', null, { state: 'filable' }),
        ],
        edges: [
          edge('issue_2', 'issue_1'),
          edge('issue_3', 'issue_1'),
          edge('issue_4', 'issue_1'),
          edge('issue_1', 'row:app:next'),
        ],
        blocking: {},
      },
      NOW,
    )
    expect(lines).toEqual([
      '- x2 app: issue_2, issue_3, up to 12 h, behind issue_1 waiting/decision 30 h',
      '- x1 app: issue_1, up to 30 h, behind app:next not filed, filable',
    ])
  })

  test('finds each set that waits on each other, and no chain', () => {
    expect(
      cyclesOf([edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('c', 'd'), edge('e', 'e'), edge('d', 'f')]),
    ).toEqual([['a', 'b', 'c'], ['e']])
  })
})

describe('renderPacket', () => {
  const render = (entries: string[], cap: number) =>
    renderPacket({ head: '# p', cap: 200, sections: [{ n: 1, title: 't', cap, entries }] })

  test('cuts at an entry boundary and counts what is left out', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((letter) => `- ${letter.repeat(60)}`) as [string, string, string]
    const packet = render([a, b, c], 40)
    expect(packet.text).toContain(`${a}\n- (cut`)
    expect(packet.text).not.toContain('bbbb')
    expect(packet.sections[0]).toMatchObject({ cut: 2 })
  })

  test('marks a first entry that cannot fit whole', () => {
    const packet = render([`- ${'x'.repeat(500)}`], 20)
    expect(packet.text).toContain('…(cut)')
    expect(packet.sections[0]?.tokens).toBeLessThanOrEqual(20)
  })
})
