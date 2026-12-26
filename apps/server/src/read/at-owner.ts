import { AT_ONCE_OPEN_MS, AT_ONCE_SOURCE } from '../kernel/at-once.ts'
import type { ReadIssueDetail } from '@software-factory/contract'
import type { SQL } from 'bun'

import { specAtOwner } from './spec-path.ts'

/**
 * What waits on the owner, said once for Needs you (`needs.ts`) and the Issue's page: an unanswered Decision whose owner
 * step is open or whose default still runs down its wait, and the artifact a review wait holds for him.
 */

/** `d` is the `factory.decisions` row. A default still running down records no owner step, but he can answer now. */
export const decisionAtOwner = (sql: SQL) => sql`
  d.answered_at IS NULL AND d.withdrawn_at IS NULL AND (
    EXISTS (SELECT 1 FROM factory.decision_steps s WHERE s.decision_id = d.id AND s.step = 'owner' AND s.outcome = 'open')
    OR d.no_answer->>'default' IS NOT NULL
  )`

/**
 * A direction question answered at the ask stays with him, holding nothing: the work goes on with the recommendation and one
 * press turns it, until he answers, its Issue closes or seven days pass. The same question asked again with another case
 * supersedes the earlier one. `d` is the `factory.decisions` row.
 */
export const decisionOpenToTurn = (sql: SQL, now: Date) => sql`
  d.settled_by = 'default' AND d.source = ${AT_ONCE_SOURCE} AND d.class = 'direction' AND d.changed_at IS NULL
  AND d.answered_at > ${new Date(now.getTime() - AT_ONCE_OPEN_MS)}
  AND EXISTS (SELECT 1 FROM factory.issues o WHERE o.id = d.issue_id AND o.state <> 'closed')
  AND NOT EXISTS (SELECT 1 FROM factory.decisions n WHERE n.issue_id = d.issue_id AND n.question = d.question AND n.asked_at > d.asked_at)`

/** `i` is the Issue, `e` its latest applied event and `a` the artifact the wait holds. */
export const reviewAtOwner = (sql: SQL) => sql`
  i.state = 'waiting' AND i.wait_reason = 'review' AND e.wait->>'verdictGiven' IS NULL AND ${specAtOwner(sql)}`

/** One Issue's open Decisions that are with the owner, and the review that is. */
export async function loadAtOwner(sql: SQL, id: string): Promise<ReadIssueDetail['atOwner']> {
  const decisions: { id: string }[] = await sql`
    SELECT d.id FROM factory.decisions d WHERE d.issue_id = ${id} AND ${decisionAtOwner(sql)} ORDER BY d.asked_at`
  const reviews: { artifact_id: string; kind: string; at: Date }[] = await sql`
    SELECT a.id AS artifact_id, a.kind, e.at
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait, x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    JOIN factory.artifacts a ON a.id = e.wait->'holds'->>'id'
    WHERE i.id = ${id} AND ${reviewAtOwner(sql)}`
  const review = reviews[0]
  return {
    decisions: decisions.map((row) => row.id),
    review: review ? { artifactId: review.artifact_id, kind: review.kind, since: review.at.toISOString() } : null,
  }
}
