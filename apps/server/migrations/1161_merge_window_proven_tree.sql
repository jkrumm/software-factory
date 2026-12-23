-- A window that merged on a proof of its tree, made on top of the land ahead before it held the window (NL83), says so.
-- Expand only: the check takes one more word.

ALTER TABLE factory.merge_windows
  DROP CONSTRAINT merge_windows_ci_check,
  ADD CONSTRAINT merge_windows_ci_check CHECK (ci IN ('skipped-disjoint', 'proven-tree'));
