-- The share of a step host's cores that was busy at each minute's answer, so the Throughput Manager can tell a host that
-- stood idle from one that was full. Expand only.
ALTER TABLE factory.step_host_samples ADD COLUMN busy_pct double precision;
