-- Contract: no code reads or writes `class`, `by` and `reason` since 1088_fix_commit_class_unwritten.sql.
ALTER TABLE factory.fix_commits DROP COLUMN class, DROP COLUMN by, DROP COLUMN reason;
