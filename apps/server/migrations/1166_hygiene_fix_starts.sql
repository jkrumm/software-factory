-- A scripted fix's start, stored before its check runs (`domains/hygiene/hygiene-fixes.ts` `fixCut`). A start the server's
-- stop cut never ends, so it stays open and counts; a pass's id is its start's id. Expand only: nothing reads it but the pass.

CREATE TABLE factory.hygiene_fix_starts (
  id text PRIMARY KEY,
  repo text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz
);

CREATE INDEX hygiene_fix_starts_by_repo ON factory.hygiene_fix_starts (repo, started_at);
