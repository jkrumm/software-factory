import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { figureDays, figureNamed, figureOfChat, figureSeries, readFigure } from '../../src/read/thread-figure.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const at = (iso: string): Date => new Date(iso)

describe('the figure a chat measures', () => {
  test('the earliest named figure of the first text that names one', () => {
    expect(figureNamed(['look whether it gets faster', 'Step wait on the mini a day, closed Issues an hour'])).toBe(
      'step_wait',
    )
    expect(figureNamed(['Closed Issues an hour over 48 h, and the step waits'])).toBe('shipped')
    expect(figureNamed(['Errands that needed him'])).toBeNull()
  })

  test('the bare verb names no figure, a count or a rate of what shipped does', () => {
    expect(figureNamed(['Look at what shipped since the last look'])).toBeNull()
    expect(figureNamed(['Tokens per shipped Issue'])).toBeNull()
    expect(figureNamed(['Read changes shipped a day'])).toBe('shipped')
    expect(figureNamed(['Issues shipped per week'])).toBe('shipped')
  })

  test('full days from a week before the chat, and the usual mean of that week', () => {
    const days = figureDays({ madeAt: at('2026-12-27T04:00:00Z'), now: at('2026-12-29T17:00:00Z'), epoch: null })
    expect(days.shown).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28].map((day) => `2026-12-${day}`))
    expect(days.usual).toHaveLength(7)
    const series = figureSeries('step_wait', days, [
      { at: at('2026-12-20T10:00:00Z'), amount: 70 },
      { at: at('2026-12-28T10:00:00Z'), amount: 5.6 },
    ])
    expect(series?.usual).toBe(10)
    expect(series?.days.at(-1)).toEqual({ day: '2026-12-28', value: 6 })
    expect(series?.days.at(-2)?.value).toBe(0)
  })

  test('at most 14 days, and none before the counting epoch', () => {
    const old = figureDays({ madeAt: at('2026-11-01T00:00:00Z'), now: at('2026-12-29T00:00:00Z'), epoch: null })
    expect(old.shown).toHaveLength(14)
    const young = figureDays({
      madeAt: at('2026-12-27T00:00:00Z'),
      now: at('2026-12-29T00:00:00Z'),
      epoch: at('2026-12-27T11:00:00Z'),
    })
    expect(young).toEqual({ shown: ['2026-12-28'], usual: [] })
    expect(figureSeries('shipped', young, [])?.usual).toBeNull()
  })
})

describe('the figure of a chat, read', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  afterAll(() => db.stop())

  test('from an open measure row of a plan it holds, never a closed one', async () => {
    const row = (key: string, plan: string, open: boolean, measures: string) => db.sql`
      INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
      VALUES ('poker', ${key}, ${plan}, ${`docs/plan/${plan}/${key}.yaml`}, ${open}, 'b', 'c', ${{ measures }}::jsonb, now())`
    await row('a-read', 'a', false, 'Step wait on the mini a day')
    await row('b-read', 'b', true, 'Closed Issues an hour')
    expect(await figureOfChat(db.sql, { rhythm: null, plans: ['poker/a', 'poker/b'] })).toBe('shipped')
    expect(await figureOfChat(db.sql, { rhythm: 'the step wait', plans: ['poker/b'] })).toBe('step_wait')
    expect(await figureOfChat(db.sql, { rhythm: null, plans: ['poker/a'] })).toBeNull()
    expect(await figureOfChat(db.sql, { rhythm: null, plans: [] })).toBeNull()
  })

  test('both series read from the tables', async () => {
    const input = { madeAt: at('2026-12-27T00:00:00Z'), now: at('2026-12-29T00:00:00Z'), epoch: null }
    await db.sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split)
      VALUES (${at('2026-12-28T10:00:00Z')}, 'unit', 'granted', 180000, ${{ slots: 180000 }}::jsonb)`
    expect((await readFigure(db.sql, 'step_wait', input))?.days.at(-1)?.value).toBe(3)
    expect((await readFigure(db.sql, 'shipped', input))?.days.at(-1)).toEqual({ day: '2026-12-28', value: 0 })
  })
})
