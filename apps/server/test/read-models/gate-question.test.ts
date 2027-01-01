import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { questionsOfIssues } from '../../src/read/questions.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** An owner gate is a question on its change and its chat, as a Decision is. */
let db: TestCluster
let sql: SQL

const gate = async (
  issue: string,
  ref: string,
  extra: { default?: string; passed?: boolean } = {},
): Promise<string> => {
  const [row] = await sql`INSERT INTO factory.planning_gates
    (issue_id, kind, ref, source, created_at, default_answer, due, answers, passed_at)
    VALUES (${issue}, 'owner', ${ref}, 'plan', now() - interval '1 day', ${extra.default ?? null},
      ${extra.default ? new Date('2030-01-01T00:00:00Z') : null},
      ${[
        { answer: 'publish', does: 'it goes out' },
        { answer: 'wait', does: 'it stays' },
      ]},
      ${extra.passed ? new Date() : null})
    RETURNING id`
  return `gate_${(row as { id: string }).id}`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES
    ('issue_1', 'app', 'queued', null, 1), ('issue_2', 'app', 'closed', 'dropped', 1)`
}, 60_000)

afterAll(async () => {
  await db.stop()
})

test('an open owner gate is a question; a passed, a rested and a closed Issue’s one are not', async () => {
  const open = await gate('issue_1', 'Publish it?', { default: 'wait' })
  const bare = await gate('issue_1', 'Which name?')
  await gate('issue_1', 'Answered already?', { passed: true })
  await gate('issue_2', 'Of a closed change?')
  const rested = await gate('issue_1', 'Not now?')
  await sql`INSERT INTO factory.matters_later (matter_id, until, by, at) VALUES (${rested}, now() + interval '1 day', 'owner', now())`

  const questions = await questionsOfIssues(sql, ['issue_1', 'issue_2'])

  expect(questions.map((one) => one.id).toSorted()).toEqual([open, bare].toSorted())
  expect(questions.find((one) => one.id === open)).toMatchObject({
    matter: 'Publish it?',
    answers: [
      { answer: 'publish', means: 'it goes out' },
      { answer: 'wait', means: 'it stays' },
    ],
    proposed: 1,
    defaultAnswer: 'wait',
    defaultAt: '2030-01-01T00:00:00.000Z',
    otherwise: '"wait" is taken',
  })
  expect(questions.find((one) => one.id === bare)).toMatchObject({
    proposed: null,
    defaultAt: null,
    otherwise: 'nothing starts',
  })
})
