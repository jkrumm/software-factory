import { describe, expect, test } from 'bun:test'
import type { ChainModel, ChainNode } from '@software-factory/contract'
import { CHAIN_ISSUE_LIMIT, narrowChain } from '../../src/read/chain-narrow.ts'

const node = (id: string, repo = 'app'): ChainNode => ({
  id,
  kind: 'issue',
  repo,
  title: id,
  short: id,
  state: 'queued',
  planned: null,
  issueKind: 'feature',
  since: null,
  waitReason: null,
  notBefore: null,
  seat: null,
})
const edge = (from: string, to: string) => ({ from, to, closed: false })
const model = (nodes: ChainNode[], edges: ChainModel['edges']): ChainModel => ({
  at: '2026-12-07T00:00:00.000Z',
  nodes,
  edges,
  blocking: { issue_2: ['issue_1'] },
})

/** Three plans: a chain across two repos with a sibling on its root, a pair, and a lone node. */
const three = model(
  ['issue_1', 'issue_2', 'issue_3', 'issue_4', 'issue_5', 'issue_6', 'issue_7'].map((id) =>
    node(id, id === 'issue_1' || id === 'issue_6' ? 'lib' : 'app'),
  ),
  [edge('issue_2', 'issue_1'), edge('issue_3', 'issue_2'), edge('issue_4', 'issue_1'), edge('issue_6', 'issue_5')],
)
const ids = (chain: ChainModel) => chain.nodes.map((n) => n.id)

describe('narrowChain', () => {
  test('issue: what it waits on and what waits on it, not a sibling of its blocker', () => {
    const chain = narrowChain(three, { issue: 'issue_2' })
    expect(ids(chain)).toEqual(['issue_1', 'issue_2', 'issue_3'])
    expect(chain.edges).toEqual([edge('issue_2', 'issue_1'), edge('issue_3', 'issue_2')])
    expect(chain.hidden).toBeUndefined()
  })

  test('repo: its nodes and the edges between them; a blocker elsewhere stays in blocking', () => {
    const chain = narrowChain(three, { repo: 'app' })
    expect(ids(chain)).toEqual(['issue_2', 'issue_3', 'issue_4', 'issue_5', 'issue_7'])
    expect(chain.edges).toEqual([edge('issue_3', 'issue_2')])
    expect(chain.blocking).toEqual({ issue_2: ['issue_1'] })
  })

  test('both intersect; an Issue the chain does not hold answers nothing', () => {
    expect(ids(narrowChain(three, { issue: 'issue_2', repo: 'lib' }))).toEqual(['issue_1'])
    expect(ids(narrowChain(three, { issue: 'issue_99' }))).toEqual([])
    expect(narrowChain(three, {})).toBe(three)
  })

  test('over the limit the farthest are cut and counted', () => {
    const nodes = Array.from({ length: CHAIN_ISSUE_LIMIT + 5 }, (_, i) => node(`issue_${i + 1}`))
    const edges = nodes.slice(1).map((n, i) => edge(n.id, `issue_${i + 1}`))
    const chain = narrowChain(model(nodes, edges), { issue: 'issue_1' })
    expect(chain.nodes).toHaveLength(CHAIN_ISSUE_LIMIT)
    expect(chain.hidden).toBe(5)
    expect(ids(chain)).not.toContain(`issue_${CHAIN_ISSUE_LIMIT + 1}`)
  })
})
