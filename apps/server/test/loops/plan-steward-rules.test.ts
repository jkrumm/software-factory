import { expect, test } from 'bun:test'
import type { PlanOp } from '@software-factory/contract'
import { checkPlanOps, type Member, proofText } from '../../src/domains/planning/plan-steward.ts'

const proof = { path: 'a.ts', line: 3, quote: 'x' }
const edge = (target: string, after: string): PlanOp => ({
  kind: 'edge_remove',
  id: 'op_0000000000000001',
  target,
  after,
  proof,
})
const prio = (target: string, value: number): PlanOp => ({
  kind: 'prio',
  id: 'op_0000000000000002',
  target,
  prio: value,
  proof,
})
const issue = (state: string, p = 0, gate = false): Member => ({ kind: 'issue', state, prio: p, gate })
const members = new Map<string, Member>([
  ['issue_2', issue('queued', 10)],
  ['issue_3', issue('working', 10)],
  ['issue_4', issue('queued', 0, true)],
  ['next', { kind: 'row', state: null, prio: 0, gate: false, after: ['app:gate'] }],
])
const check = (ops: PlanOp[], subjectPrio: number | null = 60) =>
  checkPlanOps({ answer: { ops }, event: { subject: 'issue_1' }, members, subjectPrio })

test('an edge behind the subject is taken out; an edge of another head, an unknown target and a gate are refused', () => {
  const checked = check([
    edge('issue_2', 'issue_1'),
    edge('issue_2', 'issue_9'),
    edge('issue_8', 'issue_1'),
    edge('issue_4', 'issue_1'),
  ])
  expect(checked.edges.map((e) => e.issue)).toEqual(['issue_2'])
  expect(checked.refused.map((r) => r.target)).toEqual(['issue_2', 'issue_8', 'issue_4'])
})

test('an edge of an unfiled row is an edit of the plan file, and the row must hold that after entry', () => {
  const checked = check([edge('next', 'issue_1'), edge('next', 'gate')])
  expect(checked.rowEdits).toEqual([])
  expect(checked.refused.map((r) => r.why)).toEqual([
    'the row has no such after entry',
    'the edge is neither behind the subject nor the subject its own',
  ])
  const mine = checkPlanOps({
    answer: { ops: [edge('next', 'gate')] },
    event: { subject: 'gate' },
    members,
    subjectPrio: 60,
  })
  expect(mine.rowEdits).toMatchObject([{ kind: 'edge_remove', row: 'next', after: 'gate' }])
})

test('a prio only raises, never above the subject, never on a started Issue, once per target, and not without the subject’s own', () => {
  expect(check([prio('issue_2', 60)]).prios).toMatchObject([{ issue: 'issue_2', from: 10, value: 60 }])
  expect(check([prio('issue_2', 90)]).refused[0]?.why).toContain('above the subject')
  expect(check([prio('issue_2', 10)]).refused[0]?.why).toContain('does not raise')
  expect(check([prio('issue_2', 5)]).refused[0]?.why).toContain('does not raise')
  expect(check([prio('issue_3', 60)]).refused[0]?.why).toContain('a lead has started')
  expect(check([prio('issue_2', 30), prio('issue_2', 40)]).prios).toHaveLength(1)
  expect(check([prio('issue_2', 30)], null).refused[0]?.why).toContain('no priority')
  expect(check([prio('next', 20)]).rowEdits).toMatchObject([{ kind: 'prio', row: 'next', from: 0, value: 20 }])
})

test('any op that is no edge_remove or prio is kept unapplied', () => {
  const seat: PlanOp = {
    kind: 'seat',
    id: 'op_0000000000000003',
    target: 'issue_1',
    tier: 'opus',
    effort: 'high',
    why: 'x',
  }
  const add = { ...edge('issue_2', 'issue_1'), kind: 'edge_add' } as PlanOp
  const checked = check([seat, add])
  expect(checked.unapplied.map((op) => op.kind)).toEqual(['seat', 'edge_add'])
  expect([checked.edges, checked.prios, checked.rowEdits, checked.refused]).toEqual([[], [], [], []])
})

test('a proof is one line', () => {
  expect(proofText(proof)).toBe('a.ts:3 "x"')
  expect(proofText({ path: '', line: null, quote: 'two\nlines  here' })).toBe('"two lines here"')
  expect(proofText({ path: '', line: null, quote: '' })).toBe('no proof stated')
})
