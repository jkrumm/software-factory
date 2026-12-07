-- The pending edges of a row file (a target with no Issue yet, `project:key` or `issue:#<n>`) are read on every admission
-- look; this keeps that read off the rest of the ledger.
CREATE INDEX edge_events_pending ON factory.edge_events (issue_id, target, kind, id) WHERE position(':' in target) > 0;
