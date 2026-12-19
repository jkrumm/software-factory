import type { SQL } from 'bun'
import * as z from 'zod'
import type { Letter, LetterStore } from '../../domains/team/ports.ts'

const Row = z
  .object({
    day: z.string(),
    text: z.string(),
    at: z.date(),
    sent_at: z.date().nullable(),
    opened_at: z.date().nullable(),
  })
  .transform(({ sent_at, opened_at, ...row }): Letter => ({ ...row, sentAt: sent_at, openedAt: opened_at }))

const first = (rows: unknown[]): Letter | null => (rows[0] === undefined ? null : Row.parse(rows[0]))

export function postgresLetterStore(tx: SQL): LetterStore {
  const of = async (day: string): Promise<Letter | null> =>
    first(await tx`SELECT day, text, at, sent_at, opened_at FROM factory.letters WHERE day = ${day}`)
  return {
    of,
    async newest() {
      return first(await tx`SELECT day, text, at, sent_at, opened_at FROM factory.letters ORDER BY day DESC LIMIT 1`)
    },
    async keep({ day, text, at }) {
      await tx`INSERT INTO factory.letters (day, text, at) VALUES (${day}, ${text}, ${at}) ON CONFLICT (day) DO NOTHING`
      const kept = await of(day)
      if (!kept) throw new Error(`the letter of ${day} is not stored`)
      return kept
    },
    async sent(day, at) {
      await tx`UPDATE factory.letters SET sent_at = ${at} WHERE day = ${day} AND sent_at IS NULL`
    },
    async opened(day, at) {
      await tx`UPDATE factory.letters SET opened_at = ${at} WHERE day = ${day} AND opened_at IS NULL`
    },
  }
}
