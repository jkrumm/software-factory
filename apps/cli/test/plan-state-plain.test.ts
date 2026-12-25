import { expect, test } from 'bun:test'
import { planListPlain } from '../src/plain-forms.ts'

const entry = {
  plan: 'app/done',
  product: 'app',
  status: 'active',
  state: 'over',
  rank: null,
  days: 0,
  ready: 0,
  blocked: { work: 0, gate: 0, owner: 0, stranded: 0 },
  held: 0,
  appetite: null,
}

test('plan list says over for a plan that is over, and counts them', () => {
  const open = { ...entry, plan: 'app/open', state: null }
  const lines = planListPlain({ queueRead: true, plans: [entry, open] }).split('\n')
  expect(lines[0]).toStartWith('-\tover\tapp\tapp/done\t')
  expect(lines[1]).toStartWith('-\tactive\tapp\tapp/open\t')
  expect(lines[2]).toBe('over 1')
})
