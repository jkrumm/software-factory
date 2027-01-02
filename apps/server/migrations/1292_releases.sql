-- Issue 14436 (plan row ld-release): what the release loop shipped and why, and the releases asked for at once.
-- Expand only (rollback: drop both tables; the wider check stays, no row can hold `release` without the loop).

CREATE TABLE factory.releases (
  -- `release:<project>:<n>`
  key        text        PRIMARY KEY,
  repo       text        NOT NULL,
  -- the commit the loop let leave
  sha        text        NOT NULL,
  -- timer | asked | incident | security | taken_back
  reason     text        NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at   timestamptz,
  -- live | refused | busy (the lock was not free, or its process died: tried again, no release); null: it runs
  outcome    text,
  -- after a red verify: whether `make rollback` brought the version before back; null: none was due
  went_back  boolean,
  detail     text,
  CHECK ((ended_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX releases_repo_started_idx ON factory.releases (repo, started_at DESC);
-- one release of a repo at a time
CREATE UNIQUE INDEX releases_open_idx ON factory.releases (repo) WHERE ended_at IS NULL;

CREATE TABLE factory.release_asks (
  key        text        PRIMARY KEY,
  repo       text        NOT NULL,
  asked_by   text        NOT NULL,
  asked_at   timestamptz NOT NULL,
  -- the newest commit of the default branch when the loop first saw the ask
  sha        text,
  -- the release that carries it
  release    text        REFERENCES factory.releases (key),
  settled_at timestamptz
);
CREATE INDEX release_asks_open_idx ON factory.release_asks (repo) WHERE settled_at IS NULL;

-- an Issue whose change landed and waits for its release
ALTER TABLE factory.issues DROP CONSTRAINT issues_wait_reason_check;
ALTER TABLE factory.issues ADD CONSTRAINT issues_wait_reason_check CHECK (wait_reason IN (
  'timer', 'dependency', 'wall', 'unreported', 'blocked', 'lead_gone', 'regressed', 'decision', 'review', 'errand',
  'external', 'paused', 'release'));
