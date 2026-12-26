import type { SQL } from 'bun'
import * as z from 'zod'
import { EVIDENCE_SAMPLE_CAP, type EdgeNeed, SHARED_PATHS } from '../kernel/edge-need.ts'

const NeedRow = z.object({
  source: z.string(),
  added: z.coerce.number().int(),
  needed: z.coerce.number().int(),
  not_needed: z.coerce.number().int(),
  unknown: z.coerce.number().int(),
  removed: z.coerce.number().int(),
})

/**
 * Whether the edges the factory added were needed, per source (`triage`, `queue`: the word before the first colon of
 * `planning_edges.inferred_by`), over the edges added in `[from, to)`. An edge is one the factory added: a stored edge with
 * `inferred_by`, or one since taken back (`queue_edge_removals`, which keeps what the edge carried). It is
 * measured when both Issues shipped (an accepted ship's `commits` evidence, whose paths were not cut at `EVIDENCE_SAMPLE_CAP`): `needed` when the paths their commits touched
 * share one (the shared aggregator and the lockfiles left out), `not_needed` when they share none, `unknown` otherwise.
 */
export async function readEdgeNeed(tx: SQL, window: { from: Date; to: Date }): Promise<EdgeNeed[]> {
  const rows: unknown[] = await tx`
    WITH c AS (${edgeFacts(tx, window)})
    SELECT source, count(*) AS added,
      count(*) FILTER (WHERE measured AND shared) AS needed,
      count(*) FILTER (WHERE measured AND NOT shared) AS not_needed,
      count(*) FILTER (WHERE NOT measured) AS unknown,
      count(*) FILTER (WHERE removed) AS removed
    FROM c GROUP BY source ORDER BY source`
  return rows.map((raw) => {
    const row = NeedRow.parse(raw)
    return {
      source: row.source,
      added: row.added,
      needed: row.needed,
      notNeeded: row.not_needed,
      unknown: row.unknown,
      removed: row.removed,
    }
  })
}

/**
 * One row per edge the factory added in `[from, to)`: its source, the two Issues, when it was added, whether it was taken
 * back (and why: `disjoint` or `owner_wait`), whether both Issues' shipped paths are known (`measured`) and whether they share one (`shared`). The rows
 * `readEdgeNeed` counts and the judge ledger lists.
 */
export function edgeFacts(tx: SQL, window: { from: Date; to: Date }, issues?: readonly string[]) {
  const only = issues === undefined ? tx`` : tx`AND e.issue_id IN ${tx([...issues])}`
  return tx`
    WITH e AS (
      SELECT issue_id, after_issue, inferred_by, created_at AS added_at, false AS removed, NULL::text AS removal_kind
      FROM factory.planning_edges WHERE inferred_by IS NOT NULL
      UNION ALL
      SELECT issue_id, after_issue, inferred_by, added_at, true AS removed, kind AS removal_kind FROM factory.queue_edge_removals
    )
    SELECT split_part(e.inferred_by, ':', 1) AS source, e.removed, e.removal_kind, e.issue_id, e.after_issue, e.added_at,
        (EXISTS (SELECT 1 FROM factory.quality_evidence q WHERE q.issue_id = e.issue_id AND q.kind = 'commits')
          AND EXISTS (SELECT 1 FROM factory.quality_evidence q WHERE q.issue_id = e.after_issue AND q.kind = 'commits')
          AND NOT EXISTS (SELECT 1 FROM factory.quality_evidence q WHERE q.issue_id IN (e.issue_id, e.after_issue)
            AND q.kind = 'commits' AND jsonb_array_length(q.payload->'paths') >= ${EVIDENCE_SAMPLE_CAP})) AS measured,
        EXISTS (
          SELECT 1 FROM factory.quality_evidence qa
          CROSS JOIN LATERAL jsonb_array_elements_text(qa.payload->'paths') pa(path)
          JOIN factory.quality_evidence qb ON qb.issue_id = e.after_issue AND qb.kind = 'commits'
          CROSS JOIN LATERAL jsonb_array_elements_text(qb.payload->'paths') pb(path)
          WHERE qa.issue_id = e.issue_id AND qa.kind = 'commits' AND pa.path = pb.path
            AND pa.path NOT IN ${tx([...SHARED_PATHS])}) AS shared
      FROM e WHERE e.added_at >= ${window.from} AND e.added_at < ${window.to} ${only}`
}
