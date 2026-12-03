-- The owner's look at an artifact or a collection: the revision he had seen and when. One row per subject, moved forward by
-- his own open or explicit read mark (`POST /v1/artifacts/:id/read`, `POST /v1/artifact-collections/:id/read`). What changed
-- since is read off the revisions, replies and pages that are newer than the mark, never stored. A subject with no row is
-- one he has not looked at. Expand only: the previous release ignores the table (rollback: DROP TABLE factory.artifact_seen).

CREATE TABLE factory.artifact_seen (
  subject_id    text        PRIMARY KEY,
  kind          text        NOT NULL,
  revision_seen integer,
  seen_at       timestamptz NOT NULL
);
