-- A Report that asks for the owner's comments (`--comments-within` on `artifact new` and `artifact submit`): the time from
-- which its author may take its defaults without them. Null for every artifact that asks nothing. Whether he has opened it
-- is `factory.artifact_seen`, never a column here. Expand only: the previous release ignores the column
-- (rollback: ALTER TABLE factory.artifacts DROP COLUMN comments_by).

ALTER TABLE factory.artifacts ADD COLUMN comments_by timestamptz;
