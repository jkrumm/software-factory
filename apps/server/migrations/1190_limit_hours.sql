-- Plan row see-ground/sg-limit-hour: per hour, what held the factory back, with its proof. One row an hour (UTC), written once
-- by the host loop's fixed rule (`domains/improve/limit-hour.ts`) and kept for good. A correction by hand stands beside the
-- rule's verdict and never overwrites it. A row with no `rule_version` holds a correction of an hour the rule has not
-- judged; its kind is `unknown`. Expand only; no column keeps a word-list CHECK (1099_drop_enum_checks.sql).

CREATE TABLE factory.limit_hours (
  hour timestamptz PRIMARY KEY,
  kind text NOT NULL,
  -- what the rule measured and the mark it was held against, in `unit` (sets of samples, or minutes)
  figure double precision,
  unit text,
  threshold double precision,
  -- since when this kind holds, carried over from the hour before
  since timestamptz,
  -- the share of the hour the figure covers, 0 to 1
  share double precision,
  second_kind text,
  parts jsonb,
  rule_version integer,
  corrected_kind text,
  corrected_why text,
  corrected_by text,
  corrected_at timestamptz
);
