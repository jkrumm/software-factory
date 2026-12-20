-- A plan.md may name its plan, the projects it builds and its outcome. Expand only: nothing breaks before the columns are written.
ALTER TABLE factory.plans ADD COLUMN name text, ADD COLUMN about jsonb, ADD COLUMN outcome text;
