import type { SQL } from 'bun'
import { z } from 'zod'

/**
 * A mark of the newest changes that can put something before the owner or take it away: a stored reading of what waits on
 * him is never served under another mark. Sessions, agents and places are left out, bar an agent's shift: they move every few seconds
 * and ask nothing of him. A sum over the newest rows, so a transaction that commits behind a later one moves it too; one that
 * commits behind 200 later rows is missed until the next renewal.
 */
export async function askedStamp(sql: SQL): Promise<string> {
  const found: unknown[] = await sql`
    SELECT concat_ws(' ', max(seq), sum(seq)) AS stamp FROM (
      SELECT seq FROM factory.changes
      WHERE kind IN ('issue', 'decision', 'artifact', 'errand', 'signal', 'thread', 'queue', 'plan')
        OR (kind = 'agent' AND subject = 'team')
      ORDER BY seq DESC LIMIT 200) AS newest`
  return StampRow.parse(found[0]).stamp
}

const StampRow = z.object({ stamp: z.string() })
