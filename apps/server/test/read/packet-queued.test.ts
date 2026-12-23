import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PacketModel, PACKET_TOKEN_CAP } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { packetReader } from '../../src/compose-packet.ts'
import { bumpOf } from '../../src/kernel/bump-title.ts'
import { type QueuedIssue, queuedSection, readQueued } from '../../src/read/packet-queued.ts'
import { reposOf } from '../../src/read/packet-team.ts'
import { tokensOf } from '../../src/read/packet.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-22T12:00:00Z')
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000)
const repos = reposOf([{ name: 'app', repo: '/src/app' }])

const queued = (n: number, title: string, over: Partial<QueuedIssue> = {}): QueuedIssue => ({
  issue: `issue_${n}`,
  repo: 'app',
  title,
  notes: [],
  shelved: null,
  filedAt: daysAgo(1),
  ...over,
})

describe('the queued section', () => {
  test('two bumps of one package list the older as superseded', () => {
    expect(
      queuedSection([queued(1, 'Bump basalt-ui to 3.42.0 (x)'), queued(2, 'Bump basalt-ui to 3.43.0')], repos, NOW),
    ).toEqual(['- superseded bump, app, basalt-ui: issue_1 by issue_2: factory issue cancel 1 --by 2'])
  })

  test("an older bump with a person's words gets no cancel line", () => {
    const lines = queuedSection(
      [queued(1, 'Bump basalt-ui to 3.42.0', { worded: true }), queued(2, 'Bump basalt-ui to 3.43.0')],
      repos,
      NOW,
    )
    expect(lines).toEqual([
      "- likely duplicate, app: issue_2, issue_1 (a newer bump, but issue_1 carries a person's words: read them first)",
    ])
  })

  test('a higher version filed earlier is no superseded Issue to cancel', () => {
    const lines = queuedSection([queued(1, 'Bump x to 3'), queued(2, 'Bump x to 2')], repos, NOW)
    expect(lines).toEqual(['- likely duplicate, app: issue_1, issue_2 (two bumps, the newer is lower)'])
  })

  test('near-equal titles, a cited file, a shelved plan and age', () => {
    const lines = queuedSection(
      [
        queued(1, 'Fold the drain into one pass'),
        queued(2, 'Fold the drain into one pass.'),
        queued(3, 'Fix the door', { notes: ['see apps/door/src/index.ts'] }),
        queued(4, 'Door drops a route', { notes: ['apps/door/src/index.ts:3'] }),
        queued(5, 'Later work', { shelved: 'app/later', filedAt: daysAgo(12) }),
      ],
      repos,
      NOW,
    )
    expect(lines).toEqual([
      '- likely duplicate, app, near-equal title: issue_1, issue_2',
      '- likely duplicate, app, both cite apps/door/src/index.ts: issue_3, issue_4',
      '- shelved app/later: issue_5',
      '- over 10 days, app: 1, oldest 12 d: issue_5',
    ])
  })

  test('a work repo gives ids and none of its words', () => {
    const lines = queuedSection(
      [
        queued(1, 'Bump secret-pkg to 1', { repo: 'work-repo-1' }),
        queued(2, 'Bump secret-pkg to 2', { repo: 'work-repo-1' }),
      ],
      repos,
      NOW,
    )
    expect(lines.join()).not.toContain('secret')
    expect(lines).toHaveLength(1)
  })

  test('a title that is no bump', () => {
    expect(bumpOf('Update the README')).toBeNull()
    expect(bumpOf('Bump basalt-ui')).toEqual({ pkg: 'basalt-ui', version: null })
  })
})

describe('the packet with 150 queued Issues', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
    await resetMigrated(db.sql)
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
    for (let n = 1; n <= 150; n++) {
      const id = `issue_${n}`
      const title = n <= 2 ? `Bump basalt-ui to 3.4${n}.0` : `Bump package-${n % 40} to 1.${n}`
      await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'app', 'queued', 1)`
      await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
        VALUES (${`event_${n}`}, ${id}, ${`k${n}`}, 'filed',
          ${JSON.stringify({ repo: 'app', title, kind: 'feature', origin: 'you' })}::text::jsonb, 'factory', ${daysAgo(20)},
          'applied', 1, 'queued')`
    }
  })
  afterAll(() => db.stop())

  test('an Issue whose row carries no plan finds it through its plan row, and a shelved one is marked', async () => {
    await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, synced_at)
      VALUES ('app', 'old-row', 'later', 'docs/plan/later/old-row.yaml', true, 'b', 'c', ${NOW})`
    await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at)
      VALUES ('app', 'old-row', 'issue_150', ${NOW})`
    await db.sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('app/later', 'shelved', 'owner', ${NOW})`
    const shelved = (await readQueued(db.sql)).filter((one) => one.shelved !== null)
    expect(shelved.map((one) => [one.issue, one.shelved])).toEqual([['issue_150', 'app/later']])
  })

  test('stays under its budget and the section says what it cut', async () => {
    const read = await packetReader({ sql: db.sql, now: () => NOW, cap: 12 })({ member: 'queue-manager' })
    if (!read.ok) throw new Error(read.error.detail)
    const packet = PacketModel.parse(read.value)
    expect(tokensOf(packet.text)).toBeLessThanOrEqual(PACKET_TOKEN_CAP)
    const section = packet.sections.at(-1)
    if (!section) throw new Error('no section')
    expect(section.title).toBe('Queued: superseded, duplicate, shelved, old')
    expect(section.tokens).toBeLessThanOrEqual(section.cap)
    expect(section.cut).toBeGreaterThan(0)
    expect(packet.text).toContain('factory issue cancel')
  })
})
