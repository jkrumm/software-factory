-- A plan.md may name chunks: readable names for groups of row-key segments. Expand only: nothing breaks before the column is written.
ALTER TABLE factory.plans ADD COLUMN chunks jsonb;
