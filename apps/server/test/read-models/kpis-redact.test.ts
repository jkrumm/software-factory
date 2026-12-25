import { expect, test } from 'bun:test'
import type { KpiModel, KpiPart } from '@software-factory/contract'
import { redactKpis } from '../../src/read/kpis-redact.ts'

const share = (repo: string, count: number, n: number): KpiPart => ({
  key: `repo:${repo}`,
  label: repo,
  value: count / n,
  unit: 'share',
  count,
  n,
})
const waited = (repo: string, value: number): KpiPart => ({
  key: `room_wait:${repo}`,
  label: `Waited for room, not started: ${repo}`,
  value,
  unit: 'ms',
})

test('several work repos merge: a share from the summed counts, a duration summed, an open repo stays', () => {
  const model = {
    kpis: [
      {
        parts: [share('one', 1, 2), share('app', 1, 4), share('two', 3, 6)],
        beside: [waited('one', 5), waited('two', 7)],
      },
    ],
  } as unknown as KpiModel
  const [kpi] = redactKpis(model, [{ name: 'app', repo: '/src/app' }]).kpis
  expect(kpi?.parts).toEqual([{ ...share('private', 4, 8) }, share('app', 1, 4)])
  expect(kpi?.beside).toEqual([waited('private', 12)])
})
