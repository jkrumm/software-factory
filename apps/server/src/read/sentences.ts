import type { SQL } from 'bun'

/** The newest sentence of each session that said one, as rows of `{session, text, at}`; one query for all of them. */
export async function lastSentences(sql: SQL, sessions: readonly string[]): Promise<unknown[]> {
  if (sessions.length === 0) return []
  return await sql`
    SELECT s.session, x.text, x.from_at AS at FROM unnest(${sql.array([...sessions], 'TEXT')}) AS s(session)
    CROSS JOIN LATERAL (
      SELECT text, from_at FROM factory.session_story
      -- n + 0 keeps the planner on (session, n): in order of n alone it walks the whole table backwards by its key
      WHERE session = s.session AND kind = 'sentence' AND text IS NOT NULL ORDER BY n + 0 DESC LIMIT 1
    ) x`
}
