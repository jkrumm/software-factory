import { describe, expect, test } from 'bun:test'
import { ErrorBody, ProjectPlanModel } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import type { PlanningApi } from '../../src/api/planning.ts'
import { ok } from '../../src/kernel/result.ts'

/** `plan show <name>`: a project's plan rows, or with `<project>/<plan>` the rows of one plan folder. */
const TOKEN = 'owner-token-0123456789'

const state = {
  project: { name: 'solo', source: 'file', project: { work: false } },
  plan: {
    sha: 'sha-solo',
    error: null,
    warnings: [],
    pruned: 2,
    chunks: { ag: { First: ['one'] }, pg: { Second: ['two'] } },
    rows: ['ag-one', 'pg-two'].map((key) => ({
      key,
      state: 'waiting',
      issue: null,
      outcome: null,
      closedAt: null,
      reason: null,
      target: null,
    })),
    written: ['ag', 'pg'].map((plan, at) => ({
      row: { key: ['ag-one', 'pg-two'][at] },
      plan,
      path: `docs/plan/${plan}/row.yaml`,
    })),
  },
}

const held = {
  project: { name: 'held', source: 'file', project: { work: false } },
  plan: {
    sha: 'sha-held',
    error: null,
    warnings: [],
    pruned: 0,
    chunks: {},
    written: [],
    rows: [
      { key: 'parked', state: 'open', held: { issueState: 'queued', plan: 'paused' } },
      { key: 'led', state: 'open', held: { issueState: 'working', plan: 'paused' } },
      { key: 'behind', state: 'open', held: { issueState: 'queued', plan: 'active' } },
      { key: 'unfiled', state: 'waiting' },
    ].map((row) => ({ ...row, issue: null, outcome: null, closedAt: null, reason: null, target: null })),
  },
}

const app = createApp({
  tokens: { owner: TOKEN },
  health: { read: () => Promise.reject(new Error('unused')) },
  planning: { projects: async () => ok([state, held, closing]) } as unknown as PlanningApi,
  log: () => {},
})

const closing = {
  project: { name: 'closing', source: 'file', project: { work: false } },
  plan: {
    sha: 'sha-closing',
    error: null,
    warnings: ['one warning'],
    pruned: 1,
    chunks: { ag: { First: ['one'] } },
    rows: [
      { key: 'ag-one', state: 'done', outcome: 'done', closedAt: new Date('2026-01-02T00:00:00Z') },
      {
        key: 'ag-two',
        state: 'waiting',
        reason: 'waits for ag-one',
        waitCause: { kind: 'change', on: [], until: null, by: 'machine' },
      },
      { key: 'pg-one', state: 'done', outcome: 'dropped', closedAt: new Date('2026-01-02T00:00:00Z') },
      { key: 'pg-two', state: 'filable' },
    ].map((row) => ({ outcome: null, closedAt: null, reason: null, ...row, issue: null, target: null })),
    written: ['ag-one', 'ag-two', 'pg-one', 'pg-two'].map((key) => ({
      row: { key },
      plan: key.slice(0, 2),
      path: `docs/plan/${key.slice(0, 2)}/${key}.yaml`,
    })),
  },
}

async function show(name: string, query = '') {
  const response = await app.handle(
    new Request(`http://localhost/v1/projects/${encodeURIComponent(name)}/plan${query}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }),
  )
  return { status: response.status, body: await response.json() }
}

describe('plan show', () => {
  test('a project name answers every row', async () => {
    const plan = ProjectPlanModel.parse((await show('solo')).body)
    expect(plan.rows.map((row) => row.key)).toEqual(['ag-one', 'pg-two'])
    expect(plan.rows.every((row) => (row.short?.length ?? 0) <= 60)).toBe(true)
    expect(plan.pruned).toBe(2)
  })

  test('<project>/<plan> answers the rows and chunks of that plan', async () => {
    const answer = await show('solo/ag')
    expect(answer.status).toBe(200)
    const plan = ProjectPlanModel.parse(answer.body)
    expect(plan.rows.map((row) => row.key)).toEqual(['ag-one'])
    expect(plan.chunks).toEqual({ ag: { First: ['one'] } })
    expect(plan.pruned).toBe(0)
  })

  test('open=true answers only the rows that are not done, of every plan, and counts the rest', async () => {
    const answer = await show('closing', '?open=true')
    const plan = ProjectPlanModel.parse(answer.body)
    expect(plan.rows.map((row) => row.key)).toEqual(['ag-two', 'pg-two'])
    expect(plan.omitted).toEqual({ done: 2 })
    expect([plan.documents, plan.chunks, plan.warnings]).toEqual([[], {}, ['one warning']])
    const [waiting] = (answer.body as { rows: Record<string, unknown>[] }).rows
    expect(waiting?.reason).toBe('waits for ag-one')
    expect(Object.keys(waiting ?? {})).not.toContain('waitCause')
    for (const field of ['kind', 'issue', 'outcome', 'closed', 'error']) expect(waiting).not.toHaveProperty(field)

    const one = ProjectPlanModel.parse((await show('closing/pg', '?open=true')).body)
    expect([one.rows.map((row) => row.key), one.omitted, one.pruned]).toEqual([['pg-two'], { done: 1 }, 0])
  })

  test('without open the answer holds every row whole, after an open one of the same name', async () => {
    await show('closing', '?open=true')
    const body = (await show('closing')).body as { rows: Record<string, unknown>[] }
    expect(body.rows.map((row) => row.key)).toEqual(['ag-one', 'ag-two', 'pg-one', 'pg-two'])
    expect(body).not.toHaveProperty('omitted')
    expect(body.rows[3]).toMatchObject({ outcome: null, closed: null, reason: null, issue: null })
    expect(ProjectPlanModel.parse(body).chunks).toEqual({ ag: { First: ['one'] } })
  })

  test('an open row says what holds its Issue: its parked plan, a lead, or a wait', async () => {
    const answer = await show('held')
    const plan = ProjectPlanModel.parse(answer.body)
    expect(plan.rows.map((row) => [row.key, row.stands])).toEqual([
      ['parked', 'later'],
      ['led', 'work'],
      ['behind', 'waits'],
      ['unfiled', undefined],
    ])
  })

  test('an unknown plan or project is 404 and says which', async () => {
    const plan = await show('solo/nope')
    expect([plan.status, ErrorBody.parse(plan.body).error]).toEqual([404, 'project solo has no plan nope'])
    const project = await show('nope/ag')
    expect([project.status, ErrorBody.parse(project.body).error]).toEqual([404, 'no project nope'])
  })
})
