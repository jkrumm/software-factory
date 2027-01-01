import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  FLOW_MAP_STATIONS,
  type FlowListKey,
  FlowListModel,
  FlowMapModel,
  type LoopView,
} from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flowMembers, readStanding } from '../../src/api/read-flow-map.ts'
import { jamOf, readFlowList, readFlowMap } from '../../src/read/flow-map.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const productsFile = join(import.meta.dir, 'no-products.json')
let n = 0

interface Filed {
  repo?: string
  state?: 'queued' | 'working' | 'closed'
  actor?: string
  outcome?: string
  payload?: Record<string, unknown>
  since?: number
  led?: boolean
}

async function issue(number: number, options: Filed = {}) {
  const {
    repo = 'app',
    state = 'queued',
    actor = 'owner',
    payload = {},
    since = 60,
    led = state === 'working',
  } = options
  const id = `issue_${number}`
  const outcome = state === 'closed' ? (options.outcome ?? 'done') : null
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version)
    VALUES (${id}, ${repo}, ${state}, ${outcome}, ${state === 'queued' ? 1 : 2})`
  const filed = { title: `Title ${number}`, origin: 'you', kind: 'feature', ...payload }
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`ev_${number}_1`}, ${id}, ${`k_${number}_1`}, 'filed', ${JSON.stringify(filed)}::text::jsonb, ${actor},
      ${ago(since)}, 'applied', 1, NULL, 'queued')`
  if (state !== 'queued')
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
      VALUES (${`ev_${number}_2`}, ${id}, ${`k_${number}_2`}, 'seeded', '{}'::jsonb, 'factory', ${ago(since - 5)},
        'applied', 2, 'queued', ${state}, ${outcome})`
  if (led)
    await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at, started_at)
      VALUES (${id}, 1, ${`factory/${number}-1`}, ${`/w/.claude/worktrees/factory-${number}-1`}, ${ago(since - 5)}, ${ago(since - 5)})`
}

async function signal(trust: string, state: string, issueId: string | null, kind = 'alert') {
  n += 1
  await sql`INSERT INTO factory.intake_signals
      (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id,
        dismissed_by, dismissed_reason, dismissed_at)
    VALUES (${`signal_${n}`}, ${`sk_${n}`}, 'src', ${kind}, 'factory', ${trust}, 'app', ${`fp_${n}`}, 't', 't',
      ${ago(30)}, ${state}, ${issueId}, ${state === 'dismissed' ? 'judge' : null}, ${state === 'dismissed' ? 'noise' : null},
      ${state === 'dismissed' ? ago(29) : null})`
}

async function teamEvent(member: string, kind: string, payload: Record<string, unknown>) {
  n += 1
  await sql`INSERT INTO factory.team_events (key, member, kind, payload, at)
    VALUES (${`tk_${n}`}, ${member}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, ${ago(20)})`
}

const loop = (name: LoopView['name'], over: Partial<LoopView> = {}): LoopView => ({
  name,
  intervalMs: 60_000,
  onChange: false,
  running: false,
  passSince: null,
  passCountedMs: null,
  hangMs: null,
  runs: 1,
  kicks: 0,
  droppedKicks: 0,
  lastStartedAt: null,
  lastPassAt: ago(1).toISOString(),
  lastOkAt: null,
  lastError: null,
  lastSummary: 'looked at 2',
  ...over,
})

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('app', '/src/app', '{}'::jsonb, 'file', ${NOW})`
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('secret', '/src/secret', '{"work":true}'::jsonb, 'file', ${NOW})`
  // a chat, a plan, a loop, an alert, a dismissed signal, a held one, another agent's, a closed one no lead saw
  await issue(1, { payload: { filer: { session: 's1', folder: 'app' } } })
  await issue(2, { actor: 'plan:abc', payload: { plan: 'app/demo', filer: { plan: 'app:row' } } })
  await issue(3, { actor: 'factory', payload: { loop: 'hygiene' } })
  await signal('agent', 'filed', 'issue_3', 'request')
  await issue(4, { actor: 'factory', payload: { origin: 'infrastructure' } })
  await signal('machine', 'filed', 'issue_4')
  await signal('machine', 'dismissed', null)
  await signal('outside', 'held', null)
  await issue(5, { actor: 'factory', payload: { filer: { folder: 'factory-9-1', session: 's9' } } })
  await issue(6, { state: 'closed', outcome: 'cancelled', payload: { kind: 'bug' } })
  await issue(7, { state: 'working', since: 600 })
  await issue(8, { repo: 'secret', state: 'working', since: 90 })
  // ten finished visits to building of two minutes: usual two minutes, so both changes are past it
  for (let i = 1; i <= 10; i++)
    await sql`INSERT INTO factory.way_time (issue_id, project, closed_at, seconds, lost, visits)
      VALUES (${`issue_${800 + i}`}, 'app', ${ago(1440)}, '{}'::text::jsonb, '{}'::text::jsonb,
        ${JSON.stringify({ building: [120] })}::text::jsonb)`
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES ('h_open', 'lead-7', 'issue_7', 1, 'turn_started', ${ago(100)}, ${ago(100)})`
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES ('h_work', 'lead-8', 'issue_8', 1, 'turn_started', ${ago(80)}, ${ago(80)})`
  // both leads' lines are read: mid-turn, one nobody hears is never stuck
  await sql`INSERT INTO factory.session_story_cursors (session, file, read_to, state)
    VALUES ('lead-7-1', 'f', 0, '{}'::jsonb), ('lead-8-1', 'f', 0, '{}'::jsonb)`
  await teamEvent('queue-manager', 'paused', { target: 'queue-manager', reason: 'too loud', by: 'owner' })
  await teamEvent('queue-manager', 'referred', { to: 'planning', about: 'x', ask: 'y', by: ago(-60).toISOString() })
  for (const [name, loopName] of [
    ['throughput-review', 'throughput-review'],
    ['t2', 'telemetry-review'],
  ] as const)
    await sql`INSERT INTO factory.loop_calls (key, loop, repo, subject, round, claimed_at, lease_until, outcome, finished_at)
      VALUES (${`call_${name}`}, ${loopName}, 'app', 's', 1, ${ago(30)}, ${ago(20)}, 'answered', ${ago(25)})`
  await issue(9, { actor: 'factory', payload: { loop: 'telemetry' } })
  for (const by of ['judge', 'owner'])
    await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, done_at, closed_kind, closed_by)
      VALUES (${`errand_${by}`}, ${`er_${by}`}, 'issue_7', 1, 's', ${ago(50)}, ${ago(40)}, 'not_needed', ${by})`
  await sql`INSERT INTO factory.mark_sessions (id, repo, origin, pathname, url, created_at)
    VALUES ('m1', 'app', 'http://x', '/', 'http://x/', ${ago(50)})`
  for (const pathname of ['/', '/factory-mark-probe'])
    await sql`INSERT INTO factory.marks
        (key, session_id, repo, url, pathname, comment, element, element_path, payload, created_at, sent_at)
      VALUES (${`mark_${pathname}`}, 'm1', 'app', 'http://x', ${pathname}, 'c', 'e', 'p', '{}'::jsonb, ${ago(40)}, ${ago(40)})`
  await teamEvent('queue-manager', 'shift_logged', { shift: 'x', endState: 'acted', line: 'moved secret along' })
})
afterAll(() => db.stop())

const read = async () =>
  FlowMapModel.parse(
    await readFlowMap(sql, {
      now: NOW,
      window: '24h',
      productsFile,
      queueReasons: () => Promise.resolve(new Map()),
      members: flowMembers(sql, ['queue-manager', 'basalt-maintainer']),
      loops: () => [
        loop('hygiene'),
        loop('throughput'),
        loop('telemetry-review'),
        loop('errands'),
        loop('steward', { intervalMs: 0 }),
        loop('leads'),
      ],
    }),
  )

const list = async (of: FlowListKey) =>
  FlowListModel.parse(await readFlowList(sql, { now: NOW, window: '24h', productsFile, of }))

describe('flow map', () => {
  test('every count opens a list of as many, a work repo in the count alone', async () => {
    const { sources, cameIn, back } = await read()
    for (const { source, came } of sources) {
      const { total, entries, otherWork } = await list(source)
      expect([source, total]).toEqual([source, came])
      expect(entries.length + otherWork).toBe(came)
    }
    expect((await list('all')).total).toBe(cameIn)
    const chats = await list('chats')
    expect(chats.otherWork).toBe(1)
    expect(chats.entries.map((entry) => entry.issue)).not.toContain('issue_8')
    expect(chats.entries.find((entry) => entry.issue === 'issue_6')).toMatchObject({
      title: 'Title 6',
      fate: 'without',
    })
    expect((await list('repairs')).entries).toMatchObject([{ issue: 'issue_6', fate: null }])
    expect((await list('repairs')).total).toBe(back.repairs)
    expect((await list('regressions')).total).toBe(back.regressions)
    expect((await list('red_landings')).total).toBe(back.redLandings)
    expect((await list('rollbacks')).total).toBeNull()
  })

  test('a data dir with no deploy log has no rollbacks, and a log that cannot be read is not read', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'flow-map-'))
    try {
      const rollbacks = (): Promise<unknown> =>
        readFlowList(sql, { now: NOW, window: '24h', productsFile, dataDir, of: 'rollbacks' }).then((model) =>
          FlowListModel.parse(model),
        )
      expect(await rollbacks()).toMatchObject({ total: 0 })
      await mkdir(join(dataDir, 'deploys.log'))
      expect(await rollbacks()).toMatchObject({ total: null })
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  test('a member from near: its shifts without a work repo, and its charter; a loop has its last pass', async () => {
    const loops = { view: () => [loop('hygiene')] } as unknown as Parameters<typeof readStanding>[2]
    const member = await readStanding(sql, 'queue-manager', loops, NOW)
    expect(member?.shifts).toEqual([{ at: ago(20).toISOString(), text: null }])
    expect(member?.charter).toContain('## Figure')
    expect(member?.charter).not.toContain('# Queue Manager')
    expect(await readStanding(sql, 'hygiene', loops, NOW)).toMatchObject({
      shifts: [{ text: 'looked at 2' }],
      charter: null,
    })
    expect(await readStanding(sql, '../secret', loops, NOW)).toBeNull()
  })

  test('puts every input at its source and the sources add up', async () => {
    const { sources, cameIn, back } = await read()
    const of = new Map(sources.map((s) => [s.source, [s.came, s.became, s.without, s.waiting]]))
    expect(of.get('chats')).toEqual([4, 3, 1, 0])
    expect(of.get('plans')).toEqual([1, 1, 0, 0])
    expect(of.get('upkeep')).toEqual([2, 2, 0, 0])
    expect(of.get('alerts')).toEqual([3, 1, 1, 1])
    expect(of.get('agents')).toEqual([1, 1, 0, 0])
    // the doctor's probe mark is no input
    expect(of.get('marks')).toEqual([1, 0, 0, 1])
    expect(sources.reduce((total, s) => total + s.came, 0)).toBe(cameIn)
    for (const s of sources) expect(s.came).toBe(s.became + s.without + s.waiting)
    expect(back.repairs).toBe(1)
    expect(back.rollbacks).toBeNull()
  })

  test('counts the stations, finds the jam and names no work repo in a move', async () => {
    const { stations, jam, moves } = await read()
    expect(stations.map((s) => s.station)).toEqual([...FLOW_MAP_STATIONS])
    expect(stations.find((s) => s.station === 'can_start')?.count).toBe(6)
    expect(stations.find((s) => s.station === 'building')).toMatchObject({ count: 2, usualMinutes: 2 })
    // two changes over their usual time are no jam yet
    expect(jam).toBeNull()
    expect(stations.find((s) => s.station === 'building')?.over).toBe(2)
    expect(jamOf(stations.map((s) => (s.station === 'building' ? { ...s, over: 3 } : s)))).toBe('building')
    expect(moves.map((m) => m.issue)).toContain('issue_7')
    expect(moves.map((m) => m.issue)).not.toContain('issue_8')
  })

  test('a move carries the name, the minutes it was there, and why it went back', async () => {
    const window = async (from: number, to: number, exit: number, step: string | null) => {
      n += 1
      await sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code, step, cwd)
        VALUES ('app', ${ago(from)}, ${ago(from)}, ${ago(to)}, ${exit}, ${step}, '/w/.claude/worktrees/factory-7-1')`
    }
    await sql`UPDATE factory.issues SET title = 'Title 7' WHERE id = 'issue_7'`
    await window(50, 45, 1, 'merge guard')
    const moves = (await read()).moves.filter((move) => move.issue === 'issue_7')
    expect(moves.find((move) => move.to === 'landing')).toMatchObject({ name: 'Title 7', why: null })
    expect(moves.find((move) => move.from === 'landing')).toMatchObject({
      to: 'building',
      minutes: 5,
      why: 'the landing was refused at merge guard',
    })
  })

  test('shows a paused member, one with no shift yet and the judging loops', async () => {
    const { standing } = await read()
    const by = new Map(standing.map((s) => [s.id, s]))
    expect(by.get('queue-manager')).toMatchObject({
      name: 'Queue Manager',
      does: 'Runs the queue.',
      actsOn: 'cannot_yet',
      state: 'paused',
      reason: 'too loud',
      lastLine: { text: null },
    })
    expect(by.get('basalt-maintainer')).toMatchObject({ state: 'asleep', lastLine: null, acts: 0 })
    expect(by.get('hygiene')).toMatchObject({ state: 'asleep', nextAt: ago(0).toISOString(), acts: 1 })
    expect(by.get('steward')).toMatchObject({ state: 'off', nextAt: null })
    // a referral and a logged shift
    expect(by.get('queue-manager')?.acts).toBe(2)
    expect(by.get('throughput')?.acts).toBe(1)
    expect(by.get('telemetry-review')?.acts).toBe(2)
    // the owner's close is not the loop's act
    expect(by.get('errands')?.acts).toBe(1)
    expect(by.has('leads')).toBe(false)
  })
})
