-- A plan.md may carry a later block. Expand only. `about` null makes the next sync read a plan.md once more, so a block
-- let through before this column existed is stored. A broken one is read at every sync and keeps its last good `about`.
ALTER TABLE factory.plans ADD COLUMN later jsonb;
UPDATE factory.plans SET about = NULL WHERE parse_error IS NULL;
