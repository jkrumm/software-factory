-- Plan row ov-next-cure: what an Issue cures, as the owner or an agent said it (`issue new --cures`, `issue cures`). A finding
-- of the throughput loop is not stored here: its cure is read from its figure (`domains/improve/next-cure.ts`). Expand only.

CREATE TABLE factory.limit_cures (
  issue_id text NOT NULL,
  limit_kind text NOT NULL,
  -- '' cures the limit wherever it holds
  project text NOT NULL DEFAULT '',
  by text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (issue_id, limit_kind, project)
);
