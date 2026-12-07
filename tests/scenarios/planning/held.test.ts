import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  GateAnswer,
  NeedsModel,
  PlanningPassAnswer,
  ProjectView,
  type ReadIssueDetail,
} from '@software-factory/contract'
import { must, run } from '../flow.ts'
import { type Lab, startLab } from './lab.ts'

let lab: Lab

const PLAN = `version: 1
rows:
  - key: first
    title: The first step
    facts: { why: it ships what the second builds on }
  - key: needs-it
    title: Builds on the first
    facts: { why: it needs what the first shipped }
    after: [first]
    after_needs: shipped
  - key: any-close
    title: Runs once the first is over
    facts: { why: it only follows the first }
    after: [first]
`

beforeAll(async () => {
  lab = await startLab({
    leads: true,
    repos: { app: { project: 'apiVersion: factory/v2\nname: app\nleads: 3\n', plan: PLAN } },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const pass = async () => {
  const result = await lab.cli(['plan', 'pass'])
  expect(result.code).toBe(0)
  return PlanningPassAnswer.parse(result.json)
}
const rows = async () => {
  const result = await lab.cli(['project', 'show', 'app'])
  expect(result.code).toBe(0)
  return ProjectView.parse(result.json).plan?.rows ?? []
}
const replans = async () =>
  (await lab.world.db.sql`SELECT issue_id, trigger FROM factory.replans WHERE project = 'app' ORDER BY created_at`) as {
    issue_id: string
    trigger: string
  }[]

test('a dropped row holds the row that needs it shipped and releases the plain one; the pass files no Replan for it', async () => {
  expect((await pass()).filed.map((f) => f.row)).toEqual(['first'])
  await must(lab, ['issue', 'cancel', 'issue_1', '--reason', 'not needed'])

  const held = await pass()
  expect(held.errors).toEqual([])
  expect(held.filed.map((f) => f.row)).toEqual(['any-close'])
  const byKey = new Map((await rows()).map((r) => [r.key, r]))
  expect(byKey.get('needs-it')).toMatchObject({
    state: 'waiting',
    reason: expect.stringContaining('held: app:first (issue_1 closed cancelled)'),
  })
  expect(byKey.get('any-close')?.state).toBe('open')

  // no loop answers a held row: it stays waiting with its held reason
  expect(await replans()).toEqual([])

  // a replayed pass files nothing
  expect((await pass()).filed).toEqual([])
  expect(await replans()).toEqual([])
})

test('an owner gate holds its Issue and shows in needs with what is behind it; only the owner’s side answers it', async () => {
  const issue = await lab.file('app', 'Waits for the arena verdict')
  const behind = await lab.file('app', 'Builds on the arena')
  await must(lab, ['issue', 'link', behind, '--after', issue])
  const [gate] = (await lab.world.db.sql`
    INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
    VALUES (${issue}, 'owner', 'Which arena?', 'test', now()) RETURNING id`) as { id: string }[]
  const name = `gate_${gate?.id}`

  await pass()
  const needs = NeedsModel.parse((await must(lab, ['read', 'needs'])).json)
  expect(needs.items.find((item) => item.id === name)).toMatchObject({ kind: 'gate', holds: { issues: [behind] } })
  const shown = async () => (await must(lab, ['issue', 'show', issue])).json as ReadIssueDetail
  expect(await shown()).toMatchObject({
    waitingOnOwner: true,
    ownerGates: [{ id: name, question: 'Which arena?', default: null, answer: null }],
  })

  const lead = await run(lab, ['gate', 'answer', name, '--answer', 'the first'], 'agent')
  expect(lead.code).toBe(3)
  expect((await shown()).ownerGates?.[0]?.answer).toBeNull()

  const answered = GateAnswer.parse((await must(lab, ['gate', 'answer', name, '--answer', 'the second'])).json)
  expect(answered).toMatchObject({ gate: name, issue, result: 'answered' })
  expect((await shown()).ownerGates?.[0]).toMatchObject({ answer: 'the second', answeredBy: 'owner' })
  expect(NeedsModel.parse((await must(lab, ['read', 'needs'])).json).counts.gate).toBe(0)
})
