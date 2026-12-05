-- A note's claim says when it was first tried, not that anything reached the lead: `sent_at` is when the last call that may
-- have typed or started it began, empty while there was none. A call that typed nothing (a refusal, a 'busy' answer) puts
-- the earlier value back. Only a turn after it proves delivery. No backfill: a claim open across the deploy is typed again,
-- which is the safe side of not knowing whether it was.
ALTER TABLE factory.lead_deliveries ADD COLUMN sent_at timestamptz;
