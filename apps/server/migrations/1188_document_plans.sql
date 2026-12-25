-- A document finds its plan by rules (domains/checkpoints/plan-of.ts). Expand only; rollback: drop the three columns and the index.

-- When the rules last read a document; null: never. The pass reads it again when it, or a plan, changed since.
ALTER TABLE factory.artifacts ADD COLUMN plans_checked_at timestamptz;
-- The product of the repo of a document no rule gives a plan; null while it has one.
ALTER TABLE factory.artifacts ADD COLUMN plan_product text;
-- The document ids a plan.md names. Null makes the next sync read the file once more.
ALTER TABLE factory.plans ADD COLUMN documents jsonb;

CREATE INDEX artifact_plans_by_plan ON factory.artifact_plans (plan);
