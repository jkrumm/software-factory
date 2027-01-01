-- Issue 14415 (plan row ld-red): the changes a red batch run names, and when a lead was asked to take them back.
-- Expand only (rollback: drop both columns).
ALTER TABLE factory.batch_verdicts
  ADD COLUMN culprits      jsonb       NOT NULL DEFAULT '[]',
  ADD COLUMN asked_back_at timestamptz;
