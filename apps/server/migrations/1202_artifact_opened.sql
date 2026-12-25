-- When the owner last opened a document's page, apart from the read mark: "mark read" in a list moves seen_at only. Set by
-- the read call with `opened: true` (`POST /v1/artifacts/:id/read`), counted at most once in ten minutes, never by a relayed
-- mark. Marks made before this have none. Expand only: the previous release ignores the columns (rollback: DROP COLUMN both).

ALTER TABLE factory.artifact_seen ADD COLUMN opened_at timestamptz;
ALTER TABLE factory.artifact_seen ADD COLUMN opened_count integer NOT NULL DEFAULT 0;
