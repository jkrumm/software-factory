import type { SQL } from 'bun'
import * as z from 'zod'
import type { BatchStore } from '../../domains/quality/batch.ts'

const LatestRow = z.object({ sha: z.string(), asked_at: z.date() })
const RepairRow = z.object({ landed: z.boolean() })

export function postgresBatchStore(tx: SQL): BatchStore {
  return {
    async claim({ key, repo, sha, reason, at, retryBefore }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.batch_runs (key, repo, sha, reason, asked_at)
        VALUES (${key}, ${repo}, ${sha}, ${reason}, ${at})
        ON CONFLICT (key) DO UPDATE SET reason = excluded.reason, asked_at = excluded.asked_at, problem = NULL
          WHERE batch_runs.started_at IS NULL AND batch_runs.asked_at < ${retryBefore}
        RETURNING key`
      return rows.length > 0
    },

    async settle(key, at, problem) {
      await tx`
        UPDATE factory.batch_runs SET started_at = ${problem === null ? at : null}, problem = ${problem} WHERE key = ${key}`
    },

    async latest(repo) {
      const [row] = await tx`
        SELECT sha, asked_at FROM factory.batch_runs WHERE repo = ${repo} AND problem IS NULL
        ORDER BY asked_at DESC LIMIT 1`
      if (!row) return null
      const { sha, asked_at } = LatestRow.parse(row)
      return { sha, askedAt: asked_at }
    },

    async repairLanded({ project, slug, since, later = false }) {
      const [row] = await tx`
        SELECT EXISTS (
          SELECT 1 FROM factory.merge_windows w
          JOIN factory.lead_attempts a ON a.worktree_path = w.cwd
          JOIN factory.intake_subjects s ON s.issue_id = a.issue_id
          WHERE w.project = ${project} AND w.released_at >= ${since} AND w.exit_code = 0 AND w.acquired_at IS NOT NULL
            AND (NOT ${later}::boolean OR w.acquired_at > ${since})
            AND s.source = 'checks' AND starts_with(s.subject, ${`${slug}:`})) AS landed`
      return RepairRow.parse(row).landed
    },
  }
}
