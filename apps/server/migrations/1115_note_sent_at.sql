-- A note's claim says when it was first tried, not that anything reached the lead: `sent_at` is when the last call that may
-- have typed or started it began, empty while there was none. A call that typed nothing (a refusal, a 'busy' answer) puts
-- the earlier value back. Only a turn after it proves delivery.
ALTER TABLE factory.lead_deliveries ADD COLUMN sent_at timestamptz;
-- Open claims keep the proof they had before this column.
UPDATE factory.lead_deliveries SET sent_at = claimed_at WHERE kind = 'note' AND typed_at IS NULL;
