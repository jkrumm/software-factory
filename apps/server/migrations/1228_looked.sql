-- "Look at" (GET /v1/look-at): when the owner last opened a finished plan's card or a ship's picture. A document keeps its own
-- time (factory.artifact_seen.opened_at). Expand only; rollback: drop the table.
CREATE TABLE factory.looked (
  -- issue_<n> or <project>/<plan>
  subject text PRIMARY KEY,
  at timestamptz NOT NULL
);
