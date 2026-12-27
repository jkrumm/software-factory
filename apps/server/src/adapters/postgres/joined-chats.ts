import type { SQL } from 'bun'

/** A chat and every chat joined into it, as the CTE `joined (thread)`: `WITH RECURSIVE ${joinedChats(sql, n)} …`. */
export const joinedChats = (tx: SQL, thread: number) => tx`joined (thread) AS (
  SELECT ${thread}::int
  UNION SELECT t.thread FROM factory.threads t JOIN joined j ON t.joined_into = j.thread
)`
