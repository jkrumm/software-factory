import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { loopReads } from '../../src/read/loops.ts'

/*
 * The watches the telemetry probe follows: those that ended with a verdict, each with the commit its newest accepted ship
 * landed (the merged commit, else the last of its commits) and the repo it landed in.
 */
let db: TestCluster
const T0 = new Date('2026-12-08T04:00:00Z')
const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000)

async function ended(input: {
  issue: string
  repo?: string
  answer: 'passed' | 'regressed' | 'ended' | null
  endedAt: Date
  commits?: unknown
}) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${input.issue}, 'email-gateway', 'watching', null, 1)`
  await db.sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, detail, reported)
    VALUES (${`s_${input.issue}`}, ${input.issue}, 1, ${`ship_${input.issue}`}, ${at(-30)}, 'accepted', null, '{}'::jsonb)`
  if (input.commits)
    await db.sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
      VALUES (${`e_${input.issue}`}, ${input.issue}, 1, ${`ship_${input.issue}`}, 'commits', ${at(-30)}, ${JSON.stringify(input.commits)}::text::jsonb)`
  await db.sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
    VALUES (${`w:${input.issue}`}, ${input.issue}, 1, 1, ${at(-29)}, 0, ${input.answer}, ${input.answer ? input.endedAt : null})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const landed = { commits: ['aaaaaaa1', 'bbbbbbb2'], landedAt: null, mergedAt: null, deploys: true, paths: [] }
  await ended({ issue: 'issue_1', answer: 'passed', endedAt: at(-25), commits: { ...landed, mergedSha: 'ccccccc3' } })
  await ended({ issue: 'issue_2', answer: 'regressed', endedAt: at(-26), commits: landed })
  await ended({ issue: 'issue_3', answer: 'ended', endedAt: at(-25), commits: landed })
  await ended({ issue: 'issue_4', answer: null, endedAt: at(-25), commits: landed })
  await ended({ issue: 'issue_5', answer: 'passed', endedAt: at(-3), commits: landed })
  await ended({ issue: 'issue_6', answer: 'passed', endedAt: at(-27) })
  await ended({ issue: 'issue_7', answer: 'passed', endedAt: at(-28), commits: { ...landed, repo: 'argo' } })
})
afterAll(() => db.stop())

test('a passed or regressed watch in the span is listed newest first, with the merged commit or the last of its commits', async () => {
  const found = await loopReads(db.sql).endedWatches({ from: at(-48), to: at(-24) }, 10)
  expect(found.map((w) => [w.issue, w.repo, w.commit])).toEqual([
    ['issue_1', 'email-gateway', 'ccccccc3'],
    ['issue_2', 'email-gateway', 'bbbbbbb2'],
    ['issue_6', 'email-gateway', null],
    ['issue_7', 'argo', 'bbbbbbb2'],
  ])
  expect(found[0]).toMatchObject({ shippedAt: at(-30), endedAt: at(-25) })
})
