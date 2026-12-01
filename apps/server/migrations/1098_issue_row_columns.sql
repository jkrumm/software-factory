-- The Issue row gets room for what its events say, so a read stops rebuilding it from `factory.issue_events`.
-- Expand only: every column is nullable with no default, no CHECK and no index, so nothing rewrites the table. Nothing
-- reads or writes them yet; they hold NULL until the row that writes and backfills them ships, and a release without
-- that row ignores them. `seat` and `wait` are the `Issue` type's objects as JSON.
ALTER TABLE factory.issues
  ADD COLUMN title text,
  ADD COLUMN kind text,
  ADD COLUMN origin text,
  ADD COLUMN seat jsonb,
  ADD COLUMN size text,
  ADD COLUMN checkpoint text,
  ADD COLUMN attempt integer,
  ADD COLUMN watch integer,
  ADD COLUMN filed_at timestamptz,
  ADD COLUMN updated_at timestamptz,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN wait jsonb;
