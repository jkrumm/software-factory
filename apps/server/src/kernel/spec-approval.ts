/**
 * Whether the Issue aliased `i` has an approved Spec: the latest revision of its latest Spec got a verdict that lets the
 * build start. One SQL, so the planning store and the reads cannot differ.
 */
export const SPEC_APPROVED_SQL = `COALESCE((
  SELECT v.verdict IN ('looks_good', 'with_notes')
  FROM factory.artifacts a
  LEFT JOIN factory.verdicts v ON v.artifact_id = a.id
    AND v.revision = (SELECT max(n) FROM factory.artifact_revisions WHERE artifact_id = a.id)
  WHERE a.issue_id = i.id AND a.kind = 'spec'
    AND EXISTS (SELECT 1 FROM factory.artifact_revisions r WHERE r.artifact_id = a.id)
  ORDER BY a.created_at DESC, a.id DESC LIMIT 1
), false)`
