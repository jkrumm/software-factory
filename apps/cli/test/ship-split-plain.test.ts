import { emptySeen, emptyUpkeep, type ShipSplitModel } from '@software-factory/contract'
import { expect, test } from 'bun:test'
import { shipSplitPlain } from '../src/plain-forms.ts'

test('read ship-split says who sees the ships of each day that has one', () => {
  const day = { planned: 0, upkeep: emptyUpkeep(), seen: emptySeen() }
  const model: ShipSplitModel = {
    from: '2026-12-01T12:00:00.000Z',
    to: '2026-12-02T12:00:00.000Z',
    days: ['2026-12-01', '2026-12-02'],
    went: [],
    projects: [
      {
        project: 'app',
        planned: 2,
        upkeep: emptyUpkeep(),
        weeks: [],
        days: [
          { ...day, day: '2026-12-01' },
          { ...day, day: '2026-12-02', planned: 2, seen: { ...emptySeen(), him: 2 } },
        ],
      },
    ],
  }
  expect(shipSplitPlain(model)).not.toContain('day 2026-12-01')
  expect(shipSplitPlain(model)).toContain(
    'app\tday 2026-12-02\tothers 0\thim 2\tlibrary 0\tagents 0\tnobody 0\tnot said 0',
  )
})
