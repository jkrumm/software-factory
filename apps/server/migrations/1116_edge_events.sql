-- Keep the queue's table in place while recording the facts that rebuild its edges.
ALTER TABLE factory.planning_edges
  ADD COLUMN kind text NOT NULL DEFAULT 'after',
  ADD COLUMN days integer,
  ADD COLUMN held_at timestamptz,
  DROP CONSTRAINT planning_edges_pkey,
  ADD PRIMARY KEY (issue_id, after_issue, kind);

CREATE TABLE factory.edge_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issue_id text NOT NULL REFERENCES factory.issues (id),
  -- An Issue id or a project:row key; an unfiled target has no Issue row to reference yet.
  target text NOT NULL,
  kind text NOT NULL,
  days integer,
  op text NOT NULL,
  source text NOT NULL,
  actor text NOT NULL,
  reason text,
  at timestamptz NOT NULL,
  -- Preserve the legacy row's provenance and timestamps without inventing a past transition.
  inferred_by text,
  held_at timestamptz,
  satisfied_at timestamptz
);

CREATE INDEX edge_events_by_issue ON factory.edge_events (issue_id, id);

-- The surviving row is authoritative at the backfill boundary. A pair can have been swept and then added
-- again, even at the same clock tick. Replay historical removals before seeding the surviving rows.
INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, reason, at, inferred_by)
SELECT issue_id, after_issue, 'after', 'removed', 'sweep', 'factory', reason, removed_at, inferred_by
FROM factory.queue_edge_removals
ORDER BY removed_at, issue_id, after_issue;

INSERT INTO factory.edge_events
  (issue_id, target, kind, days, op, source, actor, at, inferred_by, held_at, satisfied_at)
SELECT issue_id, after_issue, kind, days, 'added',
  CASE WHEN inferred_by LIKE 'triage:%' THEN 'triage' WHEN inferred_by LIKE 'queue:%' THEN 'queue' ELSE 'owner' END,
  CASE WHEN inferred_by LIKE 'triage:%' OR inferred_by LIKE 'queue:%' THEN 'factory' ELSE 'owner' END,
  created_at, inferred_by, held_at, satisfied_at
FROM factory.planning_edges
ORDER BY issue_id, after_issue, kind;
