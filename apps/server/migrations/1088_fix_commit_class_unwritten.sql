-- Expand: the fix-causes pass no longer writes `class` and `by` (`reason` is nullable already). The defaults keep both
-- NOT NULL, so the code before this one still reads every row. A later migration drops the three columns.
ALTER TABLE factory.fix_commits ALTER COLUMN class SET DEFAULT 'other';
ALTER TABLE factory.fix_commits ALTER COLUMN by SET DEFAULT 'rule';
