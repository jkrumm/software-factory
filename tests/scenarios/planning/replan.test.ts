import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  ArtifactReply,
  AskRaised,
  DecisionReply,
  NeedsModel,
  PlanningPassAnswer,
  ReplanAnswer,
} from '@software-factory/contract'
import { admitted, fileIssue, must, settle, tick } from '../flow.ts'
import { mustRoute } from '../harness.ts'
import { type Lab, startLab } from './lab.ts'

let lab: Lab

const project = (name: string) => `apiVersion: factory/v2\nname: ${name}\nleads: 3\n`

beforeAll(async () => {
  lab = await startLab({
    leads: true,
    repos: { app: { project: project('app') }, chain: { project: project('chain') }, bare: {} },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const replanIssues = async (title: string) => {
  const rows = await lab.world.db.sql`
    SELECT r.issue_id, r.trigger, r.ask, i.state FROM factory.replans r JOIN factory.issues i ON i.id = r.issue_id
    WHERE r.project = ${title} ORDER BY r.created_at, r.issue_id`
  return rows as { issue_id: string; trigger: string; ask: string | null; state: string }[]
}
const notes = async (issue: string) => {
  const rows = await lab.world.db.sql`
    SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted' ORDER BY version`
  return rows.map((r: { text: string }) => r.text)
}
const replan = async (...args: string[]) => {
  const result = await lab.cli(['plan', 'replan', ...args])
  expect(result.code).toBe(0)
  return ReplanAnswer.parse(result.json)
}

test('the owner files one Replan per project: the second call adds its ask as a note and files nothing', async () => {
  const first = await replan('app', '--ask', 'drop the export work')
  expect(first).toMatchObject({ filed: true, existing: false })
  const [issue] = await replanIssues('app')
  expect(issue).toMatchObject({ issue_id: first.issue, trigger: 'owner', ask: 'drop the export work', state: 'queued' })
  const [title] = await lab.world.db.sql`
    SELECT payload->>'title' AS title, payload->>'kind' AS kind, payload->>'origin' AS origin
    FROM factory.issue_events WHERE issue_id = ${first.issue} AND kind = 'filed'`
  expect(title).toMatchObject({ title: 'Replan: app', kind: 'chore', origin: 'you' })
  const [lead] = await notes(first.issue)
  expect(lead).toContain('ask: drop the export work')
  expect(lead).toContain('Playbook:')

  const second = await replan('app', '--ask', 'and split the importer')
  expect(second).toEqual({ issue: first.issue, filed: false, existing: true })
  expect(await replanIssues('app')).toHaveLength(1)
  expect((await notes(first.issue)).at(-1)).toBe('ask: and split the importer')

  const unknown = await lab.cli(['plan', 'replan', 'nothing'])
  expect(unknown.code).toBe(4)
  const work = await lab.cli(['plan', 'replan', 'bare'])
  expect(work.code).toBe(4)
})

test("the Replan's lead raises a Decision, which reaches Needs you, and submits a Spec the rules settle", async () => {
  const [open] = await replanIssues('app')
  const id = open?.issue_id ?? ''
  await admitted(lab, id)
  await tick(lab)
  const asked = AskRaised.parse(
    (
      await must(lab, [
        'issue',
        'ask',
        id,
        '--body',
        JSON.stringify({
          attempt: 1,
          class: 'direction',
          hold: 'this test answers it',
          whyYours: 'Whether the export ships is a product call.',
          question: 'Drop the export row or keep it?',
          recommendation: 'drop',
          checked: 'Read the plan and the open Issues.',
          options: [
            { label: 'drop', leadsTo: 'no export', reversible: true, cost: 'the row is gone' },
            { label: 'keep', leadsTo: 'the export is built', reversible: true, cost: 'it stays queued' },
          ],
          noAnswer: { consequence: 'The Spec keeps the row.' },
        }),
      ])
    ).json,
  )
  await mustRoute(lab.server, 'POST', '/v1/checkpoints/pass')
  const needs = () => must(lab, ['read', 'needs']).then((r) => NeedsModel.parse(r.json))
  expect((await needs()).items.find((item) => item.id === asked.decision.id)).toMatchObject({ kind: 'decision' })
  DecisionReply.parse((await must(lab, ['decision', 'answer', asked.decision.id, 'drop'])).json)

  const submitted = ArtifactReply.parse(
    (
      await must(lab, [
        'artifact',
        'submit',
        id,
        '--body',
        JSON.stringify({
          attempt: 1,
          kind: 'spec',
          title: 'Replan: app',
          content:
            '# Replan\n\n## Build\n\nDrop row export.\n\n## Decided\n\nDrop it: unused.\n\n```replan\n{"plan":["export"],"edges":{"add":[],"remove":[]},"cancel":[]}\n```',
        }),
      ])
    ).json,
  )
  expect(submitted.issue).toMatchObject({ state: 'waiting', waitReason: 'review' })
  // a changed row that is no gate's is settled by rule: it never reaches the owner
  await mustRoute(lab.server, 'POST', '/v1/checkpoints/pass')
  expect((await needs()).items.find((item) => item.id === submitted.artifact.id)).toBeUndefined()
})

test('a long wait with an Issue behind it files no Replan', async () => {
  const head = await fileIssue(lab, { repo: 'chain', title: 'The head' })
  await admitted(lab, head)
  await tick(lab)
  const behind = await fileIssue(lab, { repo: 'chain', title: 'Behind it' })
  await settle(lab, behind)
  await must(lab, ['plan', 'after', '--body', JSON.stringify({ issue: behind, after: [head] })])
  await must(lab, ['issue', 'defer', head, '--attempt', '1', '--until', '2099-01-01T00:00:00Z'])

  const pass = async () => PlanningPassAnswer.parse((await must(lab, ['plan', 'pass'])).json)
  expect((await pass()).errors).toEqual([])
  expect(await replanIssues('chain')).toEqual([])
  await pass()
  expect(await replanIssues('chain')).toEqual([])
})
