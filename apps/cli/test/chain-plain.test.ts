import { describe, expect, test } from 'bun:test'
import type { ChainModel, ChainNode } from '@software-factory/contract'
import { chainPlain } from '../src/plain-forms.ts'

const node = (id: string, state = 'queued', title = id): ChainNode => ({
  id,
  kind: 'issue',
  repo: 'app',
  title,
  short: title,
  state,
  planned: null,
  issueKind: 'feature',
  since: null,
  waitReason: null,
  notBefore: null,
  seat: null,
})

const model: ChainModel = {
  at: '2026-12-07T00:00:00.000Z',
  nodes: [node('issue_1', 'closed'), node('issue_2'), node('issue_3'), node('issue_4'), node('issue_5')],
  edges: [
    { from: 'issue_3', to: 'issue_1', closed: true },
    { from: 'issue_3', to: 'issue_4', closed: false },
    { from: 'issue_4', to: 'issue_2', closed: false },
    { from: 'issue_5', to: 'issue_3', closed: false },
  ],
  blocking: {},
}

describe('read chain --format plain', () => {
  test('one line per node, the closed ones last, a title cut at 60 characters', () => {
    const lines = chainPlain({
      ...model,
      nodes: [node('issue_1', 'closed'), node('issue_2', 'queued', 'x'.repeat(80))],
    })
    expect(lines.split('\n')).toEqual([`issue_2\tqueued\tapp\t${'x'.repeat(59)}…`, 'issue_1\tclosed\tapp\tissue_1'])
  })

  test('the root is named when the answer is whole', () => {
    expect(chainPlain(model, { issue: '3' })).toContain('blocked by: (root issue_2)')
  })

  test('--issue with --repo says that other repos are left out', () => {
    const narrowed = {
      ...model,
      nodes: [node('issue_3'), node('issue_4')],
      edges: [{ from: 'issue_3', to: 'issue_4', closed: false }],
    }
    expect(chainPlain(narrowed, { issue: 'issue_3', repo: 'app' }).split('\n')).toEqual([
      'issue_3\tqueued\tapp\tissue_3',
      'blocked by:',
      'issue_4\tqueued\tapp\tissue_4',
      'only app: blockers and waiters in other repos are not listed, leave out --repo for them',
    ])
  })

  test('with --issue the asked one first, then blocked by with the root, blocking, and the rest', () => {
    expect(chainPlain({ ...model, hidden: 3 }, { issue: '3' }).split('\n')).toEqual([
      'issue_3\tqueued\tapp\tissue_3',
      'blocked by:',
      'issue_2\tqueued\tapp\tissue_2',
      'issue_4\tqueued\tapp\tissue_4',
      'blocking:',
      'issue_5\tqueued\tapp\tissue_5',
      'also connected:',
      'issue_1\tclosed\tapp\tissue_1',
      '(3 more not shown)',
    ])
  })
})
