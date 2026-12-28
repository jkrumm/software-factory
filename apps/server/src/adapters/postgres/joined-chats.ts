import type { SQL } from 'bun'

/** A chat and every chat joined into it, as the CTE `joined (thread)`: `WITH RECURSIVE ${joinedChats(sql, n)} …`. */
export const joinedChats = (tx: SQL, thread: number) => tx`joined (thread) AS (
  SELECT ${thread}::int
  UNION SELECT t.thread FROM factory.threads t JOIN joined j ON t.joined_into = j.thread
)`

/** As `joinedChats` for many chats at once, as the CTE `joined (root, thread)`. */
export const joinedRoots = (tx: SQL, threads: readonly number[]) => tx`joined (root, thread) AS (
  SELECT thread, thread FROM factory.threads WHERE thread IN ${tx([...threads])}
  UNION SELECT j.root, t.thread FROM factory.threads t JOIN joined j ON t.joined_into = j.thread
)`

/**
 * The CTE `chain (thread, message, issue)`: the rows of `seed`, and for each what replaced its Issue, however often.
 * `standing` leaves the ends of each chain, for a row aliased `c`.
 */
export const chainOf = (tx: SQL, seed: unknown) => tx`chain (thread, message, issue) AS (
  ${seed}
  UNION SELECT c.thread, c.message, e.issue_id FROM chain c
    JOIN factory.planning_edges e ON e.after_issue = c.issue AND e.kind = 'supersedes'
)`

export const standing = (tx: SQL) => tx`
  NOT EXISTS (SELECT 1 FROM factory.planning_edges e WHERE e.after_issue = c.issue AND e.kind = 'supersedes')`
