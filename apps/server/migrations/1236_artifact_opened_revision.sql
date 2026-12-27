-- What a document held when the owner last had its page open, and the revision he had open before that: what "changes
-- since your last look" (GET /v1/artifacts/:id/changes) starts from. Moved by the read call with `opened: true` only;
-- opened_before is dropped at an opening twelve hours after opened_revision was first open. A mark made before this takes
-- the newest revision that existed when he last opened the page. Expand only: the previous release ignores the columns
-- (rollback: DROP COLUMN all three).

ALTER TABLE factory.artifact_seen ADD COLUMN opened_revision integer;
ALTER TABLE factory.artifact_seen ADD COLUMN opened_revision_at timestamptz;
ALTER TABLE factory.artifact_seen ADD COLUMN opened_before integer;

UPDATE factory.artifact_seen s
SET opened_revision = (SELECT max(r.n) FROM factory.artifact_revisions r
      WHERE r.artifact_id = s.subject_id AND r.created_at <= s.opened_at),
    opened_revision_at = s.opened_at
WHERE s.opened_at IS NOT NULL;
