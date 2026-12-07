import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChainNode, PacketModel, PACKET_TOKEN_CAP } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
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
    expect(packet.sections.map((section) => section.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(packet.sections.reduce((sum, section) => sum + section.cap, 0)).toBe(PACKET_TOKEN_CAP)
    for (const section of packet.sections) expect(section.tokens).toBeLessThanOrEqual(section.cap)
    expect(packet.sections.some((section) => section.cut > 0)).toBe(true)
    expect(packet.text).toContain("cut at this section's cap")
    expect(packet.text).not.toContain('section not built')
    expect(packet.text).toContain('- horizon read not built')
  })

  test('prints a drain of 25 as one line with its setter and its release, and flags a cycle', async () => {
    const { text } = await build()
    expect(text.match(/drained drain x25/g)).toHaveLength(1)
    expect(text).toContain(
      '- drained drain x25 since 21 Nov, setter orchestrator: factory queue set run --project drained',
    )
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

  test("is the shift runner's packet, with the shift and wakes it sends; another member gets its wakes", async () => {
    const wakes = [{ key: 'referral:x', reason: 'a given reason', kind: 'queued' as const, at: ago(1) }]
    const sent = await shiftPacket(reader())({ member: QM, shift: '15', wakes })
    expect(sent.ok && sent.value).toContain('a given reason')
    const other = await shiftPacket(reader())({ member: 'basalt-maintainer', shift: '2', wakes })
    expect(other.ok && other.value).toStartWith('# Shift 2 of basalt-maintainer')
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
    expect((await get('/v1/packet/basalt-maintainer', tokens.owner)).status).toBe(404)
    expect((await get('/v1/packet/queue-manager?since=999', tokens.owner)).status).toBe(422)
  })
})

describe('staleSection', () => {
  test("a work repo's drain, which names no switch, is one line with one command", () => {
    const entries = [1, 2, 3].map((n) => ({
      issue: `issue_${n}`,
      repo: 'private',
      project: 'private',
      kind: 'drain' as const,
      root: null,
      setter: 'owner',
      since: ago(100).toISOString(),
      hours: 100,
      lastAct: null,
    }))
    const group = {
      project: 'private',
      kind: 'drain' as const,
      setter: 'owner',
      count: 3,
      since: ago(100).toISOString(),
    }
    const lines = staleSection({
      at: NOW.toISOString(),
      thresholdHours: 72,
      queueRead: true,
      count: 3,
      groups: [{ ...group, words: 'private drain x3' }],
      entries,
    })
    expect(lines).toEqual(['- private drain x3: factory issue show issue_1'])
  })
})

describe('chainSection', () => {
  const node = (id: string, hours: number | null, extra: object = {}): ChainNode => ({
    id,
    kind: hours === null ? 'row' : 'issue',
    repo: 'app',
    title: 'x',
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
