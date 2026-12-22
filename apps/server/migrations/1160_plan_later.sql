-- A plan.md may carry a later block. Expand only. `about` null makes the next sync read every plan.md once more, so a block
-- let through before this column existed is stored.
ALTER TABLE factory.plans ADD COLUMN later jsonb;
UPDATE factory.plans SET about = NULL;
