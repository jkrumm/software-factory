import type { SQL } from 'bun'
import * as z from 'zod'
import type { WordStore } from '../../domains/words/word.ts'

const Row = z.object({
  at: z.coerce.date(),
  route: z.string(),
  target: z.string(),
  memo: z.string().nullable(),
  sentences: z.string().nullable(),
  words: z.string().nullable(),
  conversation: z.string().nullable(),
})

/** `factory.hermes_writes`: one row per write of Hermes, a single statement each, so no transaction. */
export const postgresWordStore = (sql: SQL): WordStore => ({
  async add({ at, route, target, word }) {
    await sql`
      INSERT INTO factory.hermes_writes (at, route, target, memo, sentences, words, conversation)
      VALUES (${at}, ${route}, ${target}, ${word?.memo ?? null}, ${word?.sentences ?? null}, ${word?.text ?? null},
        ${word?.conversation ?? null})`
  },

  async list(limit) {
    const rows: unknown[] = await sql`
      SELECT at, route, target, memo, sentences, words, conversation FROM factory.hermes_writes ORDER BY id DESC LIMIT ${limit}`
    return rows.map((raw) => {
      const { at, route, target, memo, sentences, words, conversation } = Row.parse(raw)
      const word =
        memo === null || sentences === null || words === null ? null : { memo, sentences, text: words, conversation }
      return { at, route, target, word }
    })
  },
})
