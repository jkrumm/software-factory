import { expect, test } from 'bun:test'
import { AgentsModel } from '@software-factory/contract'
import { agentName, agentsView } from '../src/lib/agents-page.ts'

const row = (agent: string, kind: 'loop' | 'member', over: Record<string, unknown> = {}) => ({
  agent,
  kind,
  filed: 0,
  open: 0,
  shipped: 0,
  dropped: 0,
  noise: 0,
  share: null,
  ownerActs: 0,
  dollars: null,
  ...over,
})

/** A busy member, a noisy loop with no price, and two agents that filed nothing. */
const model = AgentsModel.parse({
  from: '2026-12-06T00:00:00.000Z',
  to: '2026-12-20T00:00:00.000Z',
  days: 14,
  agents: [
    row('queue-manager', 'member', {
      filed: 9,
      open: 1,
      shipped: 6,
      dropped: 2,
      noise: 1,
      share: 1 / 8,
      ownerActs: 3,
      dollars: 12.4,
    }),
    row('friction', 'loop', { filed: 5, open: 0, shipped: 2, dropped: 3, noise: 2, share: 0.4, ownerActs: 1 }),
    row('hygiene', 'loop', { filed: 2, open: 2 }),
    row('retro', 'loop'),
    row('basalt-maintainer', 'member'),
  ],
})

test('a member reads in words and a loop by its name', () => {
  expect(agentName({ agent: 'queue-manager', kind: 'member' })).toBe('Queue Manager')
  expect(agentName({ agent: 'hygiene', kind: 'loop' })).toBe('hygiene')
})

test('each agent that filed is a row with its figures; the cost is a rounded price or a dash', () => {
  const { rows } = agentsView(model)
  expect(rows.map((r) => r.name)).toEqual(['Queue Manager', 'friction', 'hygiene'])
  expect(rows[0]).toMatchObject({ filed: 9, shipped: 6, dropped: 2, open: 1, ownerActs: 3, cost: '$12' })
  expect(rows[1]).toMatchObject({ cost: '–', costHint: 'The price of its lead sessions could not be read.' })
  expect(rows[0]?.costHint).toBeNull()
})

test('noise is noise over closed, with the share as its hint, and a dash when none closed', () => {
  const { rows } = agentsView(model)
  expect(rows[0]).toMatchObject({ noise: '1 of 8', noiseHint: '13 % of what it filed and closed.' })
  expect(rows[1]).toMatchObject({ noise: '2 of 5', noiseHint: '40 % of what it filed and closed.' })
  expect(rows[2]).toMatchObject({ noise: '–', noiseHint: 'Nothing it filed has closed yet.' })
})

test('agents that filed nothing are one list, and the summary counts what was filed and shipped', () => {
  const view = agentsView(model)
  expect(view.quiet).toEqual(['retro', 'Basalt Maintainer'])
  expect(view).toMatchObject({ filed: 16, shipped: 8, days: 14 })
})
