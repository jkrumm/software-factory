import { describe, expect, test } from 'bun:test'
import { planFootPlain, projectPlanPlain } from '../src/plain-forms.ts'

const row = (key: string, state: 'open' | 'done' | 'waiting', plan: string | null) => ({
  key,
  state,
  title: key,
  plan,
  path: plan === null ? 'docs/plan.yaml' : `docs/plan/${plan}/${key}.yaml`,
})
const answer = { project: 'app', error: null, warnings: [], documents: [] }

describe('plan show --open, plain', () => {
  test('each plan is named above its rows, and the closed rows left out are counted', () => {
    const data = {
      ...answer,
      omitted: { done: 3 },
      rows: [row('ag-one', 'open', 'ag'), row('old', 'waiting', null), row('ag-two', 'waiting', 'ag')],
    }
    expect(projectPlanPlain(data).split('\n')).toEqual([
      'ag',
      'ag-one\topen\t-\t-\tag-one\tag\tdocs/plan/ag/ag-one.yaml',
      'ag-two\twaiting\t-\t-\tag-two\tag\tdocs/plan/ag/ag-two.yaml',
      'docs/plan.yaml',
      'old\twaiting\t-\t-\told',
    ])
    expect(planFootPlain(data)).toBe('3 closed rows left out')
  })

  test('a plan released together says first what it waits for', () => {
    const line = '9 of 12 landed; all tests and one release after the last'
    const data = { ...answer, rows: [row('ag-one', 'open', 'ag')], together: { ag: line } }
    expect(projectPlanPlain(data).split('\n')[0]).toBe(line)
    const two = { ...data, together: { ag: line, big: '1 of 2 landed; all tests and one release after the last' } }
    expect(projectPlanPlain(two).split('\n')[0]).toBe(`ag: ${line}`)
  })

  test('without --open the last line names it only when more than half of the rows are done', () => {
    const rows = [row('a', 'done', 'ag'), row('b', 'open', 'ag')]
    expect(planFootPlain({ ...answer, rows })).toBe('')
    expect(planFootPlain({ ...answer, rows: [...rows, row('c', 'done', 'ag')] })).toBe('--open: the open rows only')
  })
})
