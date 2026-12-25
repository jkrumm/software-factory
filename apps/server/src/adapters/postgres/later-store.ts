import type { SQL } from 'bun'
import * as z from 'zod'
import type { LaterStore } from '../../app/matters-later.ts'

const Row = z.object({
  matter_id: z.string(),
  until: z.date().nullable(),
  sign: z.literal('macbook').nullable(),
  words: z.string().nullable(),
  by: z.string(),
  at: z.date(),
  done_at: z.date().nullable(),
  need: z.string().nullable(),
  thing: z.string().nullable(),
  command: z.string().nullable(),
  raised_at: z.date().nullable(),
})

export function postgresLaterStore(tx: SQL): LaterStore {
  return {
    async open(now) {
      const rows: unknown[] = await tx`
        SELECT l.matter_id, l.until, l.sign, l.words, l.by, l.at, e.done_at, e.need, e.thing, e.command, e.raised_at
        FROM factory.matters_later l LEFT JOIN factory.errands e ON e.id = l.matter_id
        WHERE l.ended_at IS NULL AND (l.until IS NULL OR l.until > ${now})`
      return rows.map((raw) => {
        const row = Row.parse(raw)
        const closed =
          row.done_at && row.raised_at
            ? {
                id: row.matter_id,
                need: row.need,
                thing: row.thing,
                command: row.command,
                since: row.raised_at.toISOString(),
                doneAt: row.done_at.toISOString(),
              }
            : null
        return {
          matterId: row.matter_id,
          until: row.until,
          sign: row.sign,
          words: row.words,
          by: row.by,
          at: row.at,
          closed,
        }
      })
    },

    async put(rows) {
      for (const row of rows) {
        await tx`
          INSERT INTO factory.matters_later (matter_id, until, sign, words, by, at)
          VALUES (${row.matterId}, ${row.until}, ${row.sign}, ${row.words}, ${row.by}, ${row.at})
          ON CONFLICT (matter_id) DO UPDATE
          SET until = EXCLUDED.until, sign = EXCLUDED.sign, words = EXCLUDED.words, by = EXCLUDED.by, at = EXCLUDED.at,
            ended_at = NULL, ended_how = NULL`
      }
    },

    async end(ids, at) {
      if (ids.length === 0) return
      await tx`
        UPDATE factory.matters_later SET ended_at = ${at}, ended_how = 'now'
        WHERE matter_id IN ${tx(ids)} AND ended_at IS NULL`
    },

    async endSign(sign, at) {
      await tx`
        UPDATE factory.matters_later SET ended_at = ${at}, ended_how = 'sign' WHERE sign = ${sign} AND ended_at IS NULL`
    },
  }
}
