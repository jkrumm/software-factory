-- Issue 11446 (plan row sg-changes): what an agent or the owner turns on the machine by hand (a pace, a limit, a setting),
-- one row an act, beside the loop's findings (factory.loop_findings), which are read with it and never copied. Expand only.
-- No column keeps a word-list CHECK (1099_drop_enum_checks.sql): the contract parses every write.

CREATE TABLE factory.machine_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- made by the writer: the same key again changes nothing
  key text NOT NULL UNIQUE,
  at timestamptz NOT NULL,
  what text NOT NULL,
  -- a project name, never a path
  project text,
  issue_id text,
  -- a commit, a pull request or a setting it is found by
  ref text,
  -- who wrote it: owner, orchestrator, agent or a member
  by text NOT NULL,
  -- what was meant to move
  figure text NOT NULL,
  -- the kind of limit it serves (memory, slots, merge window)
  limit_kind text,
  -- {"text": "12 min", "value": 12, "unit": "min"}; value and unit null when the text is no plain number
  before jsonb,
  after jsonb,
  -- worked, no effect, worse, taken back, waiting or never measured; null until judged
  verdict text,
  judged_at timestamptz,
  -- where the record came from
  source text
);

CREATE INDEX machine_changes_by_at ON factory.machine_changes (at);
