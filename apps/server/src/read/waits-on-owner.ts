import type { SQL } from 'bun'
import { OWNER_WAITS } from '../kernel/edge-need.ts'

/** The Issues of these that hold an open Decision, Errand or owner gate. */
export async function askingOf(sql: SQL, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const open: { issue_id: string }[] = await sql`
    SELECT issue_id FROM factory.decisions WHERE issue_id IN ${sql(ids)} AND answered_at IS NULL AND withdrawn_at IS NULL
    UNION SELECT issue_id FROM factory.errands WHERE issue_id IN ${sql(ids)} AND done_at IS NULL
    UNION SELECT issue_id FROM factory.planning_gates WHERE issue_id IN ${sql(ids)} AND kind = 'owner' AND passed_at IS NULL`
  return new Set(open.map((row) => row.issue_id))
}

/** An open Issue waits for the owner: a wait of his, or something it asked him that is still open. */
export const waitsOnOwner = (issue: { state: string; waitReason: string | null; asking: boolean }): boolean =>
  (issue.state === 'waiting' && OWNER_WAITS.has(issue.waitReason ?? '')) || issue.asking
