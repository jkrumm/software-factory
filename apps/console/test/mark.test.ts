import { describe, expect, test } from 'bun:test'
import type { PlanFigures } from '../src/lib/talk.ts'
import { openMarks, planMarks } from '../src/lib/mark.ts'
import { planCount } from '../src/lib/plan-roadmap.ts'

const figures = (over: Partial<PlanFigures>): PlanFigures => ({
  built: 1,
  total: 3,
  steps: null,
  now: null,
  end: null,
  ...over,
})

describe('the marks of a plan bar', () => {
  test('one a step in the order sent, a filed one sharing its id with every other mark of the Issue', () => {
    const steps = [
      { key: 'a', issue: 7, title: 'Mail saves', kind: 'shipped' },
      { key: 'b', issue: null, kind: 'can_start' },
      { key: null, issue: 9, kind: 'cannot_yet' },
    ] as const
    expect(planMarks('app/p', figures({ steps })).map((one) => [one.change, one.label, one.state])).toEqual([
      ['7', 'Mail saves', 'shipped'],
      ['app/p:b', 'b', 'ready'],
      ['9', '#9', 'blocked'],
    ])
  })

  test('a plan with a count and no steps names nothing: the built ones shipped, the rest cannot yet', () => {
    expect(planMarks('app/p', figures({})).map((one) => [one.label, one.state])).toEqual([
      [null, 'shipped'],
      [null, 'blocked'],
      [null, 'blocked'],
    ])
  })

  test('the open marks of a row are the steps not built', () => {
    expect(openMarks('app/p', figures({})).map((one) => one.state)).toEqual(['blocked', 'blocked'])
    expect(openMarks('app/p', figures({ built: 3 }))).toEqual([])
  })

  test('one count, and none for a plan the roadmap lost', () => {
    expect(planCount(figures({}))).toBe('1 of 3 shipped')
    expect(planCount(figures({ built: null, total: null }))).toBeNull()
  })
})
