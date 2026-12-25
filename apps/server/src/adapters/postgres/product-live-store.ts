import type { SQL } from 'bun'
import * as z from 'zod'
import { UPKEEP_FINDING } from '../quality/store.ts'
import type { ProductLiveStore } from '../../domains/quality/product-live.ts'

const ShipRow = z.object({
  repo: z.string(),
  issue_id: z.string(),
  at: z.date(),
  sha: z.string(),
  deploys: z.boolean(),
  bump: z.boolean(),
  title: z.string(),
  filed: z.unknown(),
  live_seen_at: z.date().nullable(),
  live_commit: z.string().nullable(),
})

export function postgresProductLiveStore(tx: SQL): ProductLiveStore {
  return {
    async ships() {
      // `bump` is `UPKEEP_FINDING`, as the ship reads it; the loop adds a library's own release bump, read from the title and `filed`
      const rows: unknown[] = await tx`
        SELECT coalesce(e.payload->>'repo', i.repo) AS repo, s.issue_id, s.at,
          coalesce(e.payload->>'mergedSha', e.payload->>'landedAt', e.payload->'commits'->>0) AS sha,
          coalesce((e.payload->>'deploys')::boolean, true) AS deploys,
          coalesce((SELECT bool_and(${tx.unsafe(UPKEEP_FINDING)})
            FROM factory.loop_findings WHERE issue_id = s.issue_id), false) AS bump,
          s.live_seen_at, s.live_commit, coalesce(i.title, '') AS title,
          (SELECT f.payload FROM factory.issue_events f WHERE f.issue_id = s.issue_id AND f.kind = 'filed' LIMIT 1) AS filed
        FROM factory.quality_ships s
        JOIN factory.quality_evidence e
          ON e.source_key = s.event_key AND e.issue_id = s.issue_id AND e.kind = 'commits'
        JOIN factory.issues i ON i.id = s.issue_id
        WHERE s.result = 'accepted' AND coalesce(e.payload->>'mergedSha', e.payload->>'landedAt', e.payload->'commits'->>0) IS NOT NULL`
      return rows.map((raw) => {
        const row = ShipRow.parse(raw)
        return {
          repo: row.repo,
          issue: row.issue_id,
          at: row.at,
          sha: row.sha,
          deploys: row.deploys,
          bump: row.bump,
          title: row.title,
          filed: row.filed,
          seenAt: row.live_seen_at,
          seenCommit: row.live_commit,
        }
      })
    },

    async put(row) {
      await tx`
        INSERT INTO factory.product_live (repo, ref, commit, issue_id, since, waiting_since, behind, bumps, checked_at, problem)
        VALUES (${row.repo}, ${row.ref}, ${row.commit}, ${row.issue}, ${row.since}, ${row.waitingSince}, ${row.behind}, ${row.bumps},
                ${row.checkedAt}, ${row.problem})
        ON CONFLICT (repo) DO UPDATE SET ref = excluded.ref, commit = excluded.commit, issue_id = excluded.issue_id,
          since = excluded.since, waiting_since = excluded.waiting_since, behind = excluded.behind, bumps = excluded.bumps, checked_at = excluded.checked_at,
          problem = excluded.problem`
    },
  }
}
