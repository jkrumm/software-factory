import type { SQL } from 'bun'
import * as z from 'zod'
import { ISSUE_OUTCOMES, ISSUE_STATES } from '@software-factory/contract'
import type { FindingIssue } from '../domains/hygiene/hygiene-lifecycle.ts'
import type { HygieneReads } from '../domains/hygiene/ports.ts'

const FindingIssueRow = z.object({
  key: z.string(),
  issue: z.string(),
  state: z.enum(ISSUE_STATES),
  outcome: z.enum(ISSUE_OUTCOMES).nullable(),
  filed_at: z.date(),
  closed_at: z.date().nullable(),
  reopens: z.number().int(),
  repo: z.string(),
})

const ReviewRangeRow = z.object({ id: z.string(), base: z.string(), head: z.string() })

/** What the hygiene pass reads across the work tables: the Issues its finding keys filed. Read-only SQL on the caller's transaction. */
export function hygieneReads(tx: SQL): HygieneReads {
  return {
    async unreadShipRanges(repo) {
      const rows: unknown[] = await tx`
        SELECT q.id, q.payload->'landedRange'->>'base' AS base, q.payload->'landedRange'->>'head' AS head
        FROM factory.quality_evidence q JOIN factory.issues i ON i.id = q.issue_id
        WHERE i.repo = ${repo} AND q.kind = 'commits' AND q.payload->'landedRange' IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM factory.landed_commits l WHERE l.evidence_id = q.id)
        ORDER BY q.at, q.id`
      return rows.map((raw) => {
        const row = ReviewRangeRow.parse(raw)
        return { evidenceId: row.id, base: row.base, head: row.head }
      })
    },

    async findingIssues(repo, also) {
      // the newest Issue of each key (by when it was filed), its state, how it closed and how often it was reopened
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (lf.key) lf.key, lf.repo, i.id AS issue, i.state, i.outcome, f.at AS filed_at,
          (SELECT c.at FROM factory.issue_events c WHERE c.issue_id = i.id AND c.result = 'applied' AND c.to_state = 'closed' ORDER BY c.version DESC LIMIT 1) AS closed_at,
          (SELECT count(*) FROM factory.issue_events r WHERE r.issue_id = i.id AND r.result = 'applied' AND r.kind = 'reopened')::int AS reopens
        FROM factory.loop_findings lf
        JOIN factory.issues i ON i.id = lf.issue_id
        JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
        WHERE lf.loop = 'hygiene' AND (lf.repo = ${repo} OR starts_with(lf.key, ${also?.keyPrefix ?? null}::text))
        ORDER BY lf.key, f.at DESC, i.id DESC`
      return rows.map((raw): FindingIssue => {
        const row = FindingIssueRow.parse(raw)
        return {
          key: row.key,
          issue: row.issue,
          state: row.state,
          outcome: row.outcome,
          filedAt: row.filed_at,
          closedAt: row.state === 'closed' ? row.closed_at : null,
          reopens: row.reopens,
          repo: row.repo,
        }
      })
    },
  }
}
