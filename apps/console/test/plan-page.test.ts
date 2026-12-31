import { expect, test } from 'bun:test'
import type { PlanGraphModel, PlanGraphNode, PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'
import {
  causeWords,
  decidingSteps,
  hangsWords,
  leftWords,
  looseSteps,
  planChapters,
  planPage,
  plansAt,
  planSteps,
  shippedByDay,
  finishedWords,
} from '../src/lib/plan-page.ts'
import { thingAt } from '../src/lib/thing.ts'

const node = (id: number, key: string, over: Partial<PlanGraphNode> = {}): PlanGraphNode => ({
  id: `issue_${id}`,
  key,
  repo: 'app',
  title: `Step ${id}`,
  short: `Step ${id}`,
  issue: id,
  state: 'queued',
  closed: false,
  outcome: null,
  closedAt: null,
  seat: null,
  root: null,
  gates: [],
  minutes: 10,
  ...over,
})

const graph: PlanGraphModel = {
  at: '2026-01-05T00:00:00Z',
  plan: 'app/launch',
  chunks: { Ground: ['ground'] },
  critical: ['issue_2', 'issue_3'],
  nodes: [
    node(1, 'x-ground-a', { closed: true, outcome: 'done', closedAt: '2026-01-02T10:00:00Z' }),
    node(2, 'x-ground-b'),
    node(3, 'x-page-a'),
    node(4, 'x-page-b'),
    node(5, 'x-page-read'),
  ],
  edges: [
    { from: 'issue_1', to: 'issue_2', kind: 'after', days: null, held: false, satisfied: true },
    { from: 'issue_2', to: 'issue_3', kind: 'after', days: null, held: false, satisfied: false },
  ],
}

const entry = {
  end: { endsAt: '2026-01-08T00:00:00Z', hoursLeft: 9.4, by: 'chain', why: null },
  steps: [
    { key: 'x-ground-a', issue: 1, kind: 'shipped' },
    { key: 'x-ground-b', issue: 2, kind: 'at_work' },
    { key: 'x-page-a', issue: 3, kind: 'cannot_yet', decides: true },
    { key: 'x-page-b', issue: 4, kind: 'can_start' },
  ],
} as unknown as PlanRoadmapEntry

const steps = planSteps(graph, entry)

test('the steps are those of the roadmap, so a measurement row is none and every page counts the same', () => {
  expect(steps.map((step) => [step.issue, step.kind, step.chapter])).toEqual([
    [1, 'shipped', 'Ground'],
    [2, 'at_work', 'Ground'],
    [3, 'cannot_yet', 'page'],
    [4, 'can_start', 'page'],
  ])
})

test('a finished plan takes its steps from what the graph closed as shipped', () => {
  expect(planSteps(graph, null).map((step) => step.issue)).toEqual([1])
})

test('a step still waits for a blocker that was stopped', () => {
  const stopped = { ...entry, steps: entry.steps.map((step) => (step.issue === 2 ? { ...step, kind: 'stuck' } : step)) }
  const nodes = graph.nodes.map((one) => (one.issue === 2 ? { ...one, closed: true, outcome: 'cancelled' } : one))
  const held = planSteps({ ...graph, nodes }, stopped as PlanRoadmapEntry)
  expect(held[2]?.waits.map((wait) => wait.id)).toEqual(['issue_2'])
})

test('a later plan shows every row, none of them able to start', () => {
  expect(planSteps(graph, null, true).map((step) => step.kind)).toEqual([
    'shipped',
    'cannot_yet',
    'cannot_yet',
    'cannot_yet',
    'cannot_yet',
  ])
})

test('a step waits for the open steps only, and says the first by name', () => {
  const names = new Map(steps.map((step) => [step.id, step.name]))
  expect(steps[1]?.waits).toEqual([])
  expect(causeWords(steps[2] as (typeof steps)[number], names)).toBe('Waits for Step 2')
})

test('chapters lead with what moves; loose steps wait for nothing and hold nothing', () => {
  expect(planChapters(steps).map((one) => [one.name, one.done, one.waits])).toEqual([
    ['Ground', 1, ''],
    ['page', 0, 'after Ground'],
  ])
  expect(looseSteps(steps)).toBe(1)
  // held from outside the plan, by a gate or a date, is no step that waits for nothing
  expect(looseSteps(steps.map((step) => ({ ...step, kind: 'cannot_yet' as const })))).toBe(0)
})

test('the line of what the end hangs on follows the longest chain, and none without a known end', () => {
  expect(hangsWords(decidingSteps(graph, entry, steps), false)).toEqual({
    words: 'The end waits for 2 steps, first: Step 2.',
    rest: ['Step 3'],
  })
  expect(hangsWords(decidingSteps(graph, entry, steps).slice(0, 1), false)?.words).toBe('The end waits for Step 2.')
  const unknown = { ...entry, end: { ...entry.end, by: 'unknown' } } as PlanRoadmapEntry
  expect(decidingSteps(graph, unknown, steps)).toEqual([])
})

test('the head says the work left and the end, or why none can be said', () => {
  expect(leftWords(entry.end, () => '8 January')).toBe('About 9 hours of work are left. It ends on 8 January.')
  expect(leftWords({ endsAt: null, hoursLeft: null, by: 'unknown', why: 'waits for a release' }, () => null)).toBe(
    'Waits for a release.',
  )
})

test('every day between the first and the last ship is a bar', () => {
  const two = [steps[0], { ...steps[0], closedAt: '2026-01-04T01:00:00Z' }] as typeof steps
  expect(shippedByDay(two, (at) => at.slice(0, 10))).toEqual([
    { day: '2026-01-02', count: 1 },
    { day: '2026-01-03', count: 0 },
    { day: '2026-01-04', count: 1 },
  ])
})

test('an address names a plan by its product or project, and one the roadmap lost is asked of each repo', () => {
  const model = { entries: [{ plan: 'app/launch', product: 'My App' }], recent: [], later: [] }
  const roadmap = model as unknown as PlanRoadmapModel
  const product = { product: 'My App', repos: ['app', 'api'] }
  expect(plansAt(roadmap, 'my-app', 'launch', product)).toEqual(['app/launch'])
  expect(plansAt(roadmap, 'app', 'launch', undefined)).toEqual(['app/launch'])
  // a configured key is neither a project nor the name
  expect(plansAt(roadmap, 'mine', 'launch', product)).toEqual(['app/launch'])
  expect(plansAt(roadmap, 'my-app', 'old', product)).toEqual(['app/old', 'api/old', 'my-app/old'])
  // a repo's address asks that repo first, though a sibling's plan of the folder is listed
  expect(plansAt(roadmap, 'api', 'launch', product)).toEqual(['api/launch', 'app/launch'])
  expect(planPage('app/launch').params).toEqual({ name: 'app', plan: 'launch' })
})

test('a link to a plan page has the menu of a plan', () => {
  expect(thingAt('/products/argo/plans/sites')).toEqual({ kind: 'plan', plan: 'argo/sites' })
  expect(thingAt('/products/argo')).toEqual({ kind: 'product', slug: 'argo' })
})

test('a finished plan counts what its chat row counts, and names what else shipped as that', () => {
  const words = (built: number, total: number, changes: number) =>
    finishedWords({ built, total }, changes, '23 December', 4)
  expect(words(81, 81, 207)).toBe(
    'Finished on 23 December after 4 days: 81 of 81 steps shipped, 207 changes with follow-ups.',
  )
  expect(words(81, 81, 81)).toBe('Finished on 23 December after 4 days: 81 of 81 steps shipped.')
  expect(words(0, 0, 12)).toBe('Finished on 23 December after 4 days: 12 changes.')
})
