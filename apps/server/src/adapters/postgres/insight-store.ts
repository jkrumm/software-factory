import { INSIGHT_RULES } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { InsightStore } from '../../domains/improve/insight-store.ts'
import { keyOf, type Candidate } from '../../domains/improve/worth.ts'

const Standing = z.object({
  id: z.coerce.number().int(),
  rule: z.enum(INSIGHT_RULES),
  product: z.string(),
  figure: z.coerce.number(),
  done: z.string().nullable(),
})

const Ended = z.object({ rule: z.string(), product: z.string(), figure: z.coerce.number(), ended_how: z.string() })

/** What an insight row holds besides its columns. */
const bodyOf = ({ rule: _rule, product: _product, figure: _figure, ...body }: Candidate): string => JSON.stringify(body)

export function postgresInsightStore(tx: SQL): InsightStore {
  return {
    async standing() {
      const rows: unknown[] = await tx`
        SELECT id, rule, product, figure, body->>'done' AS done FROM factory.insights WHERE ended_at IS NULL ORDER BY id`
      return rows.map((raw) => Standing.parse(raw))
    },

    async dismissed() {
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (rule, product) rule, product, figure, ended_how FROM factory.insights
        WHERE ended_at IS NOT NULL ORDER BY rule, product, ended_at DESC, id DESC`
      return new Map(
        rows.flatMap((raw) => {
          const row = Ended.parse(raw)
          return row.ended_how === 'not useful' ? [[keyOf(row), row.figure] as const] : []
        }),
      )
    },

    async apply(plan, at) {
      for (const { id, how } of plan.end)
        await tx`UPDATE factory.insights SET ended_at = ${at}, ended_how = ${how} WHERE id = ${id} AND ended_at IS NULL`
      for (const { id, candidate } of plan.still)
        await tx`
          UPDATE factory.insights SET figure = ${candidate.figure}, body = ${bodyOf(candidate)}::text::jsonb, last_true_at = ${at}
          WHERE id = ${id} AND ended_at IS NULL`
      for (const candidate of plan.open)
        await tx`
          INSERT INTO factory.insights (rule, product, figure, body, found_at, last_true_at)
          VALUES (${candidate.rule}, ${candidate.product}, ${candidate.figure}, ${bodyOf(candidate)}::text::jsonb, ${at}, ${at})
          ON CONFLICT (rule, product) WHERE ended_at IS NULL DO NOTHING`
    },

    async notUseful(id, at) {
      const ended: unknown[] = await tx`
        UPDATE factory.insights SET ended_at = ${at}, ended_how = 'not useful' WHERE id = ${id} AND ended_at IS NULL
        RETURNING id`
      if (ended.length > 0) return 'ended'
      const was: unknown[] = await tx`SELECT 1 FROM factory.insights WHERE id = ${id} AND ended_how = 'not useful'`
      return was.length > 0 ? 'already' : null
    },

    async useful(id) {
      const reopened: unknown[] = await tx`
        UPDATE factory.insights i SET ended_at = NULL, ended_how = NULL
        WHERE i.id = ${id} AND i.ended_how = 'not useful' AND NOT EXISTS (
          SELECT 1 FROM factory.insights o WHERE o.rule = i.rule AND o.product = i.product AND o.ended_at IS NULL)
        RETURNING i.id`
      if (reopened.length > 0) return 'reopened'
      const [row] = await tx`SELECT ended_at, ended_how FROM factory.insights WHERE id = ${id}`
      if (!row) return null
      if (row.ended_at === null) return 'already'
      return row.ended_how === 'not useful' ? 'newer' : null
    },
  }
}
