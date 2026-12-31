-- Issue 13340: an act judged worked is read once more after seven days. The verdict, after and judged_at columns hold
-- the newest reading, as every reader takes them; the first one moves here when the second is written. Expand only.

ALTER TABLE factory.machine_changes
  ADD COLUMN first_verdict text,
  ADD COLUMN first_after jsonb,
  ADD COLUMN first_judged_at timestamptz;
