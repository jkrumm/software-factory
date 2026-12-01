-- GitHub's core budget as the server saw it: every five minutes one row per rate limit window then known, with the highest
-- `used` any answer said, and the server's own requests since the last reading, by caller (counted against the budget, free
-- because unchanged, or refused for a rate limit). `factory read host` groups the rows by window.
CREATE TABLE factory.github_budget (
  at timestamptz NOT NULL,
  reset_at timestamptz NOT NULL,
  used integer NOT NULL,
  limit_total integer NOT NULL,
  -- caller -> { counted, free, refused }; on one row of a reading only, so a sum counts each request once
  calls jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (at, reset_at)
);
