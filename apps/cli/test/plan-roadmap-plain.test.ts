import { expect, test } from 'bun:test'
import { planRoadmapPlain } from '../src/plain-forms.ts'

const now = { state: 'building', holder: null }

test('a group prints one line and none of its plans’', () => {
  const entry = (plan: string) => ({
    plan,
    title: plan,
    now,
    rows: { done: 1, total: 2, inWork: 1, waiting: 0, held: 0 },
    end: { endsAt: null, hoursLeft: null, by: 'unknown', why: 'Paused' },
    next: '1 at work, the last one',
    marks: [],
  })
  const out = planRoadmapPlain({
    at: '2026-12-25T12:00:00Z',
    entries: [entry('app/a'), entry('app/alone')],
    recent: [],
    folded: { count: 0, items: [], next: null, plans: [] },
    later: [],
    initiatives: [
      {
        id: 'brain/cleanup',
        name: 'The cleanup',
        now,
        built: 287,
        total: 718,
        over: 31,
        overAt: null,
        card: null,
        plans: [{ plan: 'app/a' }, { plan: 'app/b' }],
      },
    ],
  }).split('\n')
  expect(out.filter((line) => line.startsWith('app/'))).toHaveLength(1)
  expect(out).toContain('initiative\tbrain/cleanup\tThe cleanup\tbuilding\t287/718\t31/2')
})

test('the plain lines are the same without the steps and the folded rows of the short view', () => {
  const plan = {
    plan: 'app/a',
    title: 'A',
    now,
    rows: { done: 1, total: 2, inWork: 1, waiting: 0, held: 0 },
    end: { endsAt: null, hoursLeft: null, by: 'unknown', why: 'Paused' },
    next: '1 at work, the last one',
    marks: [],
  }
  const folded = { count: 1, next: null, plans: ['app/b'] }
  const rest = { at: '2026-12-25T12:00:00Z', recent: [], later: [], initiatives: [] }
  const full = {
    ...rest,
    entries: [{ ...plan, steps: [{ key: 'a-one', issue: 1, kind: 'shipped' }] }],
    folded: { ...folded, items: [{ plan: 'app/b', title: 'B', rows: { done: 0, total: 1 }, next: null }] },
  }
  expect(planRoadmapPlain({ ...rest, entries: [plan], folded })).toBe(planRoadmapPlain(full))
})
