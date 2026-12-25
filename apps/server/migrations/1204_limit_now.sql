-- Plan row ov-now-limit: what holds the factory back this minute, a row per stretch of one kind (and project). The host loop
-- writes it (`domains/improve/limit-now.ts`); the open row, the one with no `ended_at`, is the present, and it carries
-- the kind that waits to take over with its first look. Closed rows are kept 90 days. Expand only.

CREATE TABLE factory.limit_now (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  project text,
  since timestamptz NOT NULL,
  ended_at timestamptz,
  -- the figures of the proof, the places it names and the second kind's own
  figures jsonb NOT NULL,
  second_kind text,
  seen_at timestamptz NOT NULL,
  candidate_kind text,
  candidate_project text,
  candidate_at timestamptz
);

CREATE UNIQUE INDEX limit_now_open ON factory.limit_now ((ended_at IS NULL)) WHERE ended_at IS NULL;
