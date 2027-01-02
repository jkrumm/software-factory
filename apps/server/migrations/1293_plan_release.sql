-- Issue 14534 (plan row landing): a plan whose plan.md says `release: together` is tested in full once and released once,
-- after its last row has landed. Null: the repo's own batch and cadence rules, as before. Expand only (rollback: the older
-- server never reads the column; it may stay).
ALTER TABLE factory.plans ADD COLUMN release text CHECK (release IN ('together'));
