import { InsightsModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'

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

/** The open insights, the newest found first. Work repos are in none: the pass leaves them out. */
export async function readInsights(sql: SQL): Promise<InsightsModel> {
  const rows: unknown[] = await sql`
    SELECT id, rule, product, figure, body, found_at, last_true_at FROM factory.insights
    WHERE ended_at IS NULL ORDER BY found_at DESC, id DESC`
  return InsightsModel.parse({
    insights: rows.map((raw) => {
      const row = Row.parse(raw)
      const { unit, ...body } = Body.parse(typeof row.body === 'string' ? JSON.parse(row.body) : row.body)
      return {
        id: row.id,
        rule: row.rule,
        product: row.product,
        figure: { value: row.figure, unit },
        ...body,
        foundAt: row.found_at.toISOString(),
        lastTrueAt: row.last_true_at.toISOString(),
      }
    }),
  })
}
