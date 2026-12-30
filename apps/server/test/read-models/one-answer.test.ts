import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { AtWork, FlowMapModel, LimitNowReply, NowModel, PulseModel, QueueListModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { join } from 'node:path'
import { createApp } from '../../src/api/app.ts'
import { flowMembers } from '../../src/api/read-flow-map.ts'
import { readAtWork } from '../../src/read/at-work.ts'
import { readFlowMap } from '../../src/read/flow-map.ts'
import type { QueueReasons } from '../../src/read/flow.ts'
import { countedKind, meanAtWork, nowReader } from '../../src/read/now.ts'
import { readPulseModel } from '../../src/read/pulse-headline.ts'
import { readPulse } from '../../src/read/pulse.ts'
import { readQueueList } from '../../src/read/queue-list.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** Every read that gives one of the Overview's figures, over one world: two pages never say two numbers. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const productsFile = join(import.meta.dir, 'no-products.json')

// issue_2 waits on another change as its first hold behind an account window it could start without
const reasons: QueueReasons = new Map([
  ['issue_2', { kind: 'aim', kinds: ['aim', 'chain'], message: 'm', opensAt: null }],
  ['issue_3', { kind: 'claim', kinds: ['claim'], message: 'm', opensAt: null }],
  ['issue_4', { kind: 'aim', kinds: ['aim'], message: 'm', opensAt: null }],
])

async function change(number: number, state: string, options: { repo?: string; outcome?: string } = {}) {
  const { repo = 'app', outcome = null } = options
  const id = `issue_${number}`
  const closedAt = state === 'closed' ? ago(30) : null
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version, closed_at)
    VALUES (${id}, ${repo}, ${state}, ${outcome}, 2, ${closedAt})`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`ev_${number}_1`}, ${id}, ${`k_${number}_1`}, 'filed',
      ${JSON.stringify({ title: `Title ${number}`, origin: 'you' })}::text::jsonb, 'owner', ${ago(120)}, 'applied', 1, NULL, 'queued', NULL),
      (${`ev_${number}_2`}, ${id}, ${`k_${number}_2`}, 'seeded', '{}'::jsonb, 'factory', ${closedAt ?? ago(60)}, 'applied', 2,
        'queued', ${state}, ${outcome})`
  if (state === 'working' || state === 'watching')
    await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at, started_at)
      VALUES (${id}, 1, ${`factory/${number}-1`}, ${`/w/.claude/worktrees/factory-${number}-1`}, ${ago(60)}, ${ago(60)})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
    VALUES ('app', '/src/app', '{}'::jsonb, 'file', ${NOW})`
  await change(1, 'working')
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES ('h1', 'lead-1', 'issue_1', 1, 'turn_started', ${ago(13)}, ${ago(13)})`
  await change(2, 'queued')
  await change(3, 'queued')
  await change(4, 'queued')
  await change(5, 'watching')
  await change(6, 'closed', { outcome: 'done' })
  // of no project the factory knows: counted by no read
  await change(7, 'closed', { repo: 'gone', outcome: 'done' })
})
afterAll(() => db.stop())

describe('one fact has one answer', () => {
  test('the usual at work is a mean of the buckets, each by its length', () => {
    const bucket = (from: string, to: string, atWork: number) => ({
      from,
      to,
      atWork,
      running: false,
      shipped: 0,
      queued: 0,
    })
    const buckets = [
      bucket('2026-11-07T08:00:00.000Z', '2026-11-07T10:00:00.000Z', 30),
      bucket('2026-11-07T10:00:00.000Z', '2026-11-07T10:15:00.000Z', 3),
    ]
    expect([meanAtWork(buckets), meanAtWork([])]).toEqual([27, null])
  })

  test('a change held only for the days after a closed one waits for a date in both tallies', () => {
    const hold = { cause: { kind: 'hold' }, waitsFor: ['issue_1'] }
    expect([countedKind('chain', hold), countedKind('chain', { waitsFor: [], later: 'app/x' })]).toEqual([
      'date',
      'plan_later',
    ])
    expect(countedKind('chain', { waitsFor: ['issue_1'] })).toBe('chain')
  })

  test('now, the queue, the flow map, at work and the Pulse give the same figures', async () => {
    const now = NowModel.parse(
      await nowReader({ sql, productsFile, queueReasons: () => Promise.resolve(reasons) })({ now: NOW, window: '24h' }),
    )
    const flow = FlowMapModel.parse(
      await readFlowMap(sql, {
        now: NOW,
        window: '24h',
        productsFile,
        queueReasons: () => Promise.resolve(reasons),
        members: flowMembers(sql, []),
        loops: () => [],
      }),
    )
    const atWork = AtWork.parse(await readAtWork(sql, { now: NOW, productsFile }))
    const list = QueueListModel.parse(
      await readQueueList(
        {
          sql,
          productsFile,
          look: {
            at: NOW,
            reasons,
            queue: [...reasons].map(([issue, r]) => ({
              issue,
              project: 'app',
              kind: 'feature',
              reason: { kind: r.kind, message: r.message, opensAt: null },
              reasons: (r.kinds ?? []).map((kind) => ({ kind, message: r.message, opensAt: null })),
            })),
          },
        },
        { now: NOW, query: {}, names: true },
      ),
    )
    const pulse = await readPulse(sql, { now: NOW, redact: false, queue: reasons, host: null, slots: null })
    const station = (id: string) => flow.stations.find((s) => s.station === id)?.count

    const shipped = 1
    expect([now.counts.shipped24h, station('live'), pulse.flow.shippedLast24h]).toEqual([shipped, shipped, shipped])
    const working = 1
    expect([now.counts.atWork, atWork.agents.length, pulse.states.running.count]).toEqual([working, working, working])
    expect([now.counts.proving, station('proving'), atWork.proving.length, pulse.states.proving.count]).toEqual([
      1, 1, 1, 1,
    ])
    expect([now.counts.canStart, station('can_start'), list.counts?.canStart]).toEqual([1, 1, 1])
    expect([now.counts.cannotYet, station('cannot_yet'), list.counts?.cannotYet]).toEqual([2, 2, 2])
    const chain = (groups: readonly { kind: string; count: number }[]) => groups.find((g) => g.kind === 'chain')?.count
    expect([chain(now.cannotYetReasons), chain(list.groups), pulse.states.held.reasons.chain]).toEqual([1, 1, 1])
    const [agent] = atWork.agents
    expect([agent?.station, agent?.hereMinutes]).toEqual(['building', 13])
    expect(flow.stations.find((s) => s.station === 'building')?.longestMinutes).toBe(13)
  })

  test('the Pulse, now and GET /v1/limit name the one stored limit, whatever the queue reasons say', async () => {
    const loaded: QueueReasons = new Map(
      ['issue_2', 'issue_3', 'issue_4'].map((id) => [
        id,
        { kind: 'load', kinds: ['load'], message: 'm', opensAt: null },
      ]),
    )
    const queueReasons = () => Promise.resolve(loaded)
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW, productsFile, queueReasons },
    })
    const three = async () => {
      const response = await app.handle(
        new Request('http://factory/v1/limit', { headers: { authorization: 'Bearer owner-token-0123456789' } }),
      )
      const pulse = await readPulseModel({ sql, productsFile, queueReasons }, { now: NOW, redact: true })
      const now = NowModel.parse(await nowReader({ sql, productsFile, queueReasons })({ now: NOW, window: '24h' }))
      return [PulseModel.parse(pulse).limit, now.limit, LimitNowReply.parse(await response.json()).limit]
    }
    const stretch = async (kind: string, project: string | null, places: object | null = null) => {
      await sql`DELETE FROM factory.limit_now`
      await sql`INSERT INTO factory.limit_now (kind, project, since, figures, seen_at)
        VALUES (${kind}, ${project}, ${ago(30)}, ${{ proof: [], places, second: null }}, ${ago(1)})`
    }

    await stretch('merge', null)
    const [pulse, now, limit] = await three()
    expect(pulse).toMatchObject({ kind: 'merge' })
    expect([now, limit]).toEqual([pulse, pulse])

    await stretch('places', 'app', { places: 2, ruled: false })
    const open = await three()
    expect(open[0]).toMatchObject({ kind: 'places', project: 'app', words: 'agents at once in app' })
    expect([open[1], open[2]]).toEqual([open[0], open[0]])

    await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
      VALUES ('wk', '/src/wk', '{"work":true}'::jsonb, 'file', ${NOW})`
    await stretch('places', 'wk')
    const work = await three()
    expect(work[0]).toMatchObject({ kind: 'places', project: null })
    expect(JSON.stringify(work)).not.toContain('wk')
    expect([work[1], work[2]]).toEqual([work[0], work[0]])
  })
})
