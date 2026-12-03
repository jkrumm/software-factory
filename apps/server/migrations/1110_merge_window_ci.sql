-- A window that merged without CI on its head (the repo's merge-disjoint rule, NL66) says so. Expand only: null is a
-- window that read its head's CI, and every row before this.

ALTER TABLE factory.merge_windows
  ADD COLUMN ci text CHECK (ci = 'skipped-disjoint');
