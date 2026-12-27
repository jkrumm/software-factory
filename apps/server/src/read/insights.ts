import { InsightsModel, REDONE_DAYS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { FOLLOW_MS, readFollowShips, readPairs } from './fix-follow.ts'

const Row = z.object({
  id: z.coerce.number().int(),
  rule: z.string(),
  product: z.string(),
  figure: z.coerce.number(),
  body: z.unknown(),
  found_at: z.date(),
  last_true_at: z.date(),
})

const Body = z.object({
  claim: z.string(),
  unit: z.string(),
  window: z.string(),
  counted: z.string(),
  couldBeWrong: z.string(),
  act: z.string(),
  nextReading: z.string(),
  done: z.string().nullable(),
})

const DAY_MS = 86_400_000

/**
 * The open insights, the newest found first. Work repos are in none: the pass leaves them out. A `redone` one carries
 * the changes it counts, so what it says and what it lists are one read over one window.
 */
export async function readInsights(sql: SQL, now: Date, productOf: (repo: string) => string): Promise<InsightsModel> {
  const rows: unknown[] = await sql`
    SELECT id, rule, product, figure, body, found_at, last_true_at FROM factory.insights
    WHERE ended_at IS NULL ORDER BY found_at DESC, id DESC`
  const open = rows.map((raw) => Row.parse(raw))
  const pairs = new Map<number, Awaited<ReturnType<typeof readPairs>>>()
  for (const row of open) {
    if (row.rule !== 'redone') continue
    // as of the pass that last counted them: its figure and the list must be the same changes
    const at = row.last_true_at
    const ships = await readFollowShips(sql, { from: new Date(at.getTime() - REDONE_DAYS * DAY_MS), to: at })
    // as the rule counts: a change whose 72 hours have passed
    const due = ships.filter(
      (ship) =>
        ship.landed_at && ship.landed_at.getTime() + FOLLOW_MS <= at.getTime() && productOf(ship.repo) === row.product,
    )
    pairs.set(row.id, await readPairs(sql, due, productOf))
  }
  return InsightsModel.parse({
    at: now.toISOString(),
    insights: open.map((row) => {
      const listed = pairs.get(row.id)
      const { unit, ...body } = Body.parse(typeof row.body === 'string' ? JSON.parse(row.body) : row.body)
      return {
        id: row.id,
        rule: row.rule,
        product: row.product,
        figure: { value: row.figure, unit },
        ...body,
        foundAt: row.found_at.toISOString(),
        lastTrueAt: row.last_true_at.toISOString(),
        ...(listed ? { pairs: listed } : {}),
      }
    }),
  })
}
