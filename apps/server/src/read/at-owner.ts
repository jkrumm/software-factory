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

/** `i` is the Issue, `e` its latest applied event and `a` the artifact the wait holds. */
export const reviewAtOwner = (sql: SQL) => sql`
  i.state = 'waiting' AND i.wait_reason = 'review' AND e.wait->>'verdictGiven' IS NULL AND ${specAtOwner(sql)}`

/** Each Issue's open Decisions that are with the owner, and the review that is. */
export async function atOwnerOfIssues(
  sql: SQL,
  ids: readonly string[],
): Promise<Map<string, Omit<ReadIssueDetail['atOwner'], 'questions'>>> {
  const decisions: { id: string; issue_id: string }[] = await sql`
    SELECT d.id, d.issue_id FROM factory.decisions d
    WHERE d.issue_id IN ${sql([...ids])} AND ${decisionAtOwner(sql)} ORDER BY d.asked_at`
  const reviews: { issue_id: string; artifact_id: string; kind: string; at: Date }[] = await sql`
    SELECT i.id AS issue_id, a.id AS artifact_id, a.kind, e.at
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait, x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    JOIN factory.artifacts a ON a.id = e.wait->'holds'->>'id'
    WHERE i.id IN ${sql([...ids])} AND ${reviewAtOwner(sql)}`
  return new Map(
    ids.map((id) => {
      const review = reviews.find((row) => row.issue_id === id)
      return [
        id,
        {
          decisions: decisions.filter((row) => row.issue_id === id).map((row) => row.id),
          review: review ? { artifactId: review.artifact_id, kind: review.kind, since: review.at.toISOString() } : null,
        },
      ]
    }),
  )
}
