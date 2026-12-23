import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { BASALT_PACKET_TOKEN_CAP, PacketModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresDriftStore } from '../../src/adapters/postgres/basalt-store.ts'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import { packetReader, shiftPacket } from '../../src/compose-packet.ts'
import { pinTable } from '../../src/domains/basalt/bumps.ts'
import { diffOf, type DriftParts, hashOf, normalized } from '../../src/domains/basalt/drift.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { moduleOf } from '../../src/read/packet-basalt-maintainer.ts'
import { tokensOf } from '../../src/read/packet.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/** The state of 5 December 2026: basalt-ui 3.13.0, basalt-server 1.7.0, basalt-config 1.1.1 on npm and 18 consumers. */
const NOW = new Date('2026-12-05T20:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const BM = 'basalt-maintainer'
const LIBS = ['basalt-ui', 'basalt-server', 'basalt-config']

/** Each consumer: its pins and the line of the pin table they give. */
const ui = (pin: string, behind: string): [Record<string, string>, string] => [
  { 'basalt-ui': pin },
  `basalt-ui ${pin} (${behind})`,
]
const server = (pin: string, behind: string): [Record<string, string>, string] => [
  { 'basalt-server': pin },
  `basalt-server ${pin} (${behind})`,
]
const CONSUMERS: Record<string, [Record<string, string>, string]> = {
  argo: ui('3.12.0', '1 minor behind'),
  iris: ui('3.9.0', '4 minor behind'),
  rb: ui('3.13.0', 'current'),
  home: ui('3.13.0', 'current'),
  rollhook: ui('3.13.0', 'current'),
  ...Object.fromEntries(
    ['old-1', 'old-2', 'old-3', 'old-4', 'old-5', 'old-6'].map((name) => [name, ui('2.29.0', '1 major behind')]),
  ),
  finances: server('1.6.0', '1 minor behind'),
  linewatch: server('1.5.0', '2 minor behind'),
  shutterflow: server('1.5.1', '2 minor behind'),
  vps: server('1.7.0', 'current'),
  poker: [{ 'basalt-config': '1.1.0' }, 'basalt-config 1.1.0 (1 patch behind)'],
  dotfiles: [{ 'basalt-config': '1.1.1' }, 'basalt-config 1.1.1 (current)'],
  gateway: [{ 'basalt-server': '1.5.0,1.7.0' }, 'basalt-server 1.5.0 (2 minor behind), basalt-server 1.7.0 (current)'],
}

function parts(overrides: Partial<DriftParts> = {}): DriftParts {
  return normalized({
    npm: { 'basalt-ui': '3.13.0', 'basalt-server': '1.7.0', 'basalt-config': '1.1.1' },
    pins: {
      ...Object.fromEntries(Object.entries(CONSUMERS).map(([name, [pins]]) => [name, pins])),
      'work-repo-1': { 'basalt-ui': '3.0.0' },
    },
    basaltHead: { argo: 'a'.repeat(40), iris: 'b'.repeat(40), 'work-repo-1': 'c'.repeat(40) },
    waivers: {
      argo: { total: 30, withUpstream: 2 },
      iris: { total: 48, withUpstream: 3, noGap: 4 },
      'work-repo-1': { total: 9, withUpstream: 0 },
    },
    libraries: {
      'basalt-ui': { tag: 'v3.13.0', commitsPast: 0, fragments: 0, countsSinceTag: true },
      'basalt-server': { tag: 'basalt-server@1.7.0', commitsPast: 2, fragments: 1, countsSinceTag: true },
      'basalt-config': { tag: 'basalt-config@1.1.1', commitsPast: 0, fragments: 0, countsSinceTag: true },
    },
    issues: [],
    handoffs: [],
    ...overrides,
  })
}

let db: TestCluster
let serial = 0

async function issue(n: number, repo: string, title: string, filedHoursAgo: number, state = 'queued') {
  const id = `issue_${n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, ${state}, 1)`
  serial += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${serial}`}, ${id}, ${`k${serial}`}, 'filed',
      ${JSON.stringify({ repo, title, kind: 'feature', origin: 'factory', seat: { tier: 'haiku', effort: 'high' } })}::text::jsonb,
      'factory', ${ago(filedHoursAgo)}, 'applied', 1, ${state})`
}

async function seed(): Promise<void> {
  serial = 0
  const { sql } = db
  for (const name of [...LIBS, ...Object.keys(CONSUMERS)]) {
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, 'file', '{}'::jsonb)`
  }
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('work-repo-1', '/src/work-repo-1', 'file', '{"work": true}'::jsonb)`

  await issue(1, 'basalt-server', 'Drain waits for the sockets in src/lifecycle.ts', 80)
  await issue(2, 'basalt-server', 'Boot failure drains packages/server/src/lifecycle.ts', 30)
  await issue(3, 'basalt-server', 'A SECRET ask of work-repo-1', 20)
  await issue(4, 'argo', 'Adopt the drain', 10, 'working')
  await issue(5, 'basalt-ui', 'Button size', 2)
  for (const [n, id] of [
    [1, 'issue_1'],
    [2, 'issue_2'],
  ] as const) {
    await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
      VALUES (${`signal_${n}`}, ${n === 1 ? 'agent:argo' : 'agent:work-repo-1'}, 'request', 'factory', 'agent', 'basalt-server',
        ${`f${n}`}, 'ask', 'see packages/server/src/lifecycle.ts', ${ago(30)}, 'filed', ${id})`
  }
  // a later signal that only joined a hand-filed Issue names no filer
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES ('signal_joined', 'agent:argo', 'request', 'factory', 'agent', 'basalt-ui', 'f5', 'ask', 'me too', ${ago(1)}, 'amended', 'issue_5')`
  // $1 on the Issue a consumer filed, $3 on a hand-filed one, $10 on a work repo's, $6 on another non-consumer's; older spend
  // and API credit are not counted
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES ('signal_3', 'agent:friction', 'request', 'factory', 'agent', 'basalt-server', 'f3', 'ask', 'a friction', ${ago(20)}, 'filed', 'issue_3')`
  await sql`TRUNCATE usage.sessions, usage.records_unique`
  await sql`INSERT INTO usage.sessions VALUES (1, 'claude-1', '1'), (2, 'claude-2', '2'), (3, 'claude-3', '3'), (5, 'claude-5', '5')`
  for (const [session, cost, hours, billing] of [
    [1, 1, 2, 'subscription'],
    [2, 10, 2, 'subscription'],
    [3, 6, 2, 'subscription'],
    [5, 3, 2, 'subscription'],
    [5, 50, 24 * 8, 'subscription'],
    [1, 70, 2, 'api_credit'],
  ] as const) {
    await sql`INSERT INTO usage.records_unique (session_id, model, cost_usd, ts, billing)
      VALUES (${session}, 'claude-sonnet-5-5', ${cost}, ${ago(hours)}, ${billing})`
  }
  await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at) VALUES ('issue_4', 'issue_1', ${ago(9)})`
  await sql`INSERT INTO factory.planning_prios (key, issue_id, value, actor, at)
    VALUES ('p1', 'issue_1', 50, 'owner', ${ago(5)})`
  for (const [repo, ms, exit] of [
    ['basalt-ui', 600_000, 0],
    ['basalt-ui', 600_000, 1],
    ['argo', 3_600_000, 0],
  ] as const) {
    await sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
      VALUES (${ago(1)}, 'check', ${`/src/${repo}`}, ${ms}, 0, ${exit})`
  }

  const drift = postgresDriftStore(sql)
  const before = parts({
    npm: { 'basalt-ui': '3.12.0', 'basalt-server': '1.7.0', 'basalt-config': '1.1.1' },
    basaltHead: { argo: 'd'.repeat(40), iris: 'b'.repeat(40), 'work-repo-1': 'e'.repeat(40) },
  })
  await drift.record({ at: ago(40), hash: hashOf(before), parts: before, diff: diffOf(null, before) })
  const after = parts()
  await drift.record({ at: ago(11), hash: hashOf(after), parts: after, diff: diffOf(before, after) })

  const team = postgresTeamStore(sql)
  await team.append({
    key: key('shift', BM, 1, 'started'),
    member: BM,
    at: ago(24),
    kind: 'shift_started',
    payload: { shift: '1' },
  })
  await team.append({
    key: key('shift', BM, 1, 'logged'),
    member: BM,
    at: ago(23),
    kind: 'shift_logged',
    payload: { shift: '1', endState: 'nothing', line: 'release lag 0', issues: [] },
  })
}

async function build() {
  const packet = await packetReader({ sql: db.sql, now: () => NOW, cap: 12 })({ member: BM })
  if (!packet.ok) throw new Error(packet.error.detail)
  return PacketModel.parse(packet.value)
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await resetMigrated(db.sql)
  await db.sql`CREATE SCHEMA usage`
  await db.sql`CREATE TABLE usage.sessions (id bigint PRIMARY KEY, source_session_id text, issue_id text)`
  await db.sql`CREATE TABLE usage.records_unique (
    session_id bigint, model text, input_tokens bigint, output_tokens bigint, cache_read_tokens bigint,
    cache_write_5m_tokens bigint, cache_write_1h_tokens bigint, cost_usd numeric, source text, lane_detail jsonb,
    ts timestamptz, billing text, reasoning_tokens bigint NOT NULL DEFAULT 0)`
  await seed()
})
afterAll(() => db.stop())

describe("the Basalt Maintainer's packet of 5 December", () => {
  test('lists the 18 consumers with their lag, and the major ports', async () => {
    const { text } = await build()
    expect(Object.keys(CONSUMERS)).toHaveLength(18)
    for (const [name, [, line]] of Object.entries(CONSUMERS)) expect(text).toContain(`- ${name}: ${line}\n`)
    expect(text.match(/- major: old-\d pins basalt-ui 2\.29\.0, npm has 3\.13\.0/g)).toHaveLength(6)
  })

  test('has nine sections, each under its cap, and stays under 6,000 tokens', async () => {
    const packet = await build()
    expect(packet.cap).toBe(BASALT_PACKET_TOKEN_CAP)
    expect(tokensOf(packet.text)).toBeLessThanOrEqual(BASALT_PACKET_TOKEN_CAP)
    expect(packet.sections.map((section) => section.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(packet.sections.reduce((sum, section) => sum + section.cap, 0)).toBe(BASALT_PACKET_TOKEN_CAP)
    for (const section of packet.sections) expect(section.cut).toBe(0)
  })

  test('says what moved, the libraries, their Issues, the waivers and the slots', async () => {
    const { text } = await build()
    expect(text).toContain('- basalt-ui 3.12.0 -> 3.13.0 on npm')
    expect(text).toContain('- argo: head ddddddd -> aaaaaaa')
    expect(text).toContain(
      '- basalt-server: npm 1.7.0, tag basalt-server@1.7.0, 2 commits ahead, 1 changie fragments, release lag 1 d',
    )
    expect(text).toContain('- same module, basalt-server packages/server/src/lifecycle: issue_1, issue_2')
    expect(text).toContain(
      '- issue_1 basalt-server: queued, 3 d old, prio 50, haiku high, by agent:argo, blocks issue_4 (argo, working): Drain',
    )
    expect(text).toContain('- issue_5 basalt-ui: queued, 2 h old, prio 0, haiku high, by factory: Button size')
    expect(text.indexOf('- issue_1 basalt-server')).toBeLessThan(text.indexOf('- issue_2 basalt-server'))
    expect(text).toContain(
      '- 69 untagged, 5 tagged, 4 no-gap, in 2 consumers\n- iris: 41 untagged, 3 tagged, 4 no-gap\n- argo: 28 untagged, 2 tagged, 0 no-gap',
    )
    expect(text).toContain('- basalt-ui: 25% of slot time (20 min), 1 of 2 runs red (50%)')
    expect(text).toContain('nothing: release lag 0')
  })

  test('states the share of the library dollars spent on consumer asks, and unread without the record', async () => {
    expect((await build()).text).toContain(
      '- consumer asks: 5% of library dollars ($1.00 of $20.00 list), 7 days from ',
    )
    await db.sql`ALTER TABLE usage.records_unique RENAME TO records_gone`
    try {
      expect((await build()).text).toContain('- consumer asks: unread of library dollars, 7 days from ')
    } finally {
      await db.sql`ALTER TABLE usage.records_gone RENAME TO records_unique`
    }
  })

  test('names no work repo and repeats none of the words that do', async () => {
    const { text } = await build()
    expect(text).not.toContain('work-repo-1')
    expect(text).not.toContain('SECRET')
    expect(text).toContain('by agent:private')
  })

  test('is byte-identical when the same facts are replayed, and is what the shift gets', async () => {
    const first = (await build()).text
    expect((await build()).text).toBe(first)
    await resetMigrated(db.sql)
    await seed()
    expect((await build()).text).toBe(first)
    const sent = await shiftPacket(packetReader({ sql: db.sql, now: () => NOW, cap: 12 }))({
      member: BM,
      shift: '2',
      wakes: [{ key: 'drift:x', reason: 'basalt-ui released', kind: 'queued', at: ago(1) }],
    })
    expect(sent.ok && sent.value).toContain('# Basalt Maintainer packet: shift 2')
    expect(sent.ok && sent.value).toContain('basalt-ui released')
  })
})

describe('consumer asks closed and not released', () => {
  const ask = async (n: number, source: string, sha: string) => {
    await issue(n, 'basalt-server', `Ask ${n}`, 20, 'queued')
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = ${`issue_${n}`}`
    await db.sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
      VALUES (${`signal_${n}`}, ${source}, 'request', 'factory', 'agent', 'basalt-server', ${`f${n}`}, 'ask', 'x', ${ago(20)}, 'filed', ${`issue_${n}`})`
    await db.sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, kind, source_key, payload, at)
      VALUES (${`evidence_${n}`}, ${`issue_${n}`}, 1, 'commits', ${`shipped:${n}`}, ${JSON.stringify({ commits: [], mergedSha: sha })}::text::jsonb, ${ago(2)})`
  }
  const text = async (unreleased: () => Promise<Result<string[]>>) => {
    const packet = await packetReader({ sql: db.sql, now: () => NOW, cap: 12, unreleased })({ member: BM })
    if (!packet.ok) throw new Error(packet.error.detail)
    return packet.value.text
  }

  test('names them under the library, and only those a consumer filed whose commit is past the tag', async () => {
    await ask(9034, 'agent:argo', 'f'.repeat(40))
    await ask(9035, 'agent:iris', '1'.repeat(40))
    await ask(9036, 'agent:argo', '2'.repeat(40))
    await ask(9037, 'agent:friction', 'f'.repeat(40))
    expect(await text(async () => ok(['f'.repeat(40), '1'.repeat(40)]))).toContain(
      '- basalt-server, consumer asks closed and not released: issue_9034 (argo), issue_9035 (iris)\n',
    )
  })

  test('reads basalt-config from the basalt-server repo, where its asks are filed', async () => {
    await ask(9038, 'agent:iris', '3'.repeat(40))
    expect(await text(async () => ok(['3'.repeat(40)]))).toContain(
      '- basalt-config, consumer asks closed and not released: issue_9038 (iris)\n',
    )
  })

  test('says unread when git cannot answer', async () => {
    expect(await text(async () => err(portError('gone', 'no repo')))).toContain(
      '- basalt-server, consumer asks closed and not released: unread\n',
    )
  })
})

test('a pin or an npm version that cannot be compared reads as unknown, not current', () => {
  const [row] = pinTable({
    npm: { 'basalt-ui': '3.13.0' },
    pins: { app: { 'basalt-ui': 'catalog:', 'basalt-config': '1.1.1' } },
  })
  expect(row?.pins.map((pin) => pin.lag)).toEqual(['lag unknown', 'lag unknown'])
})

test('a path names the module under src, and a document or a test names none', () => {
  expect(moduleOf('packages/server/src/telemetry/sender.ts')).toBe('packages/server/src/telemetry')
  expect(moduleOf('packages/server/src/lifecycle.ts')).toBe('packages/server/src/lifecycle')
  expect(moduleOf('scripts/release.sh')).toBe('scripts/release')
  expect(moduleOf('docs/release.md')).toBeNull()
  expect(moduleOf('packages/server/test/lifecycle.test.ts')).toBeNull()
})
