-- A lead's `defer` waits through the same tables as every other wait: its Issues are edges, its releases and pull
-- requests gates. A gate keeps what the passing look found, for the woken lead.
ALTER TABLE factory.planning_gates ADD COLUMN outcome text;

-- The dependency waits that stand now get their edges, so one table holds every edge.
WITH waits AS (
  SELECT i.id AS issue_id, jsonb_array_elements_text(e.wait->'after') AS after_issue, e.at
  FROM factory.issues i
  JOIN LATERAL (
    SELECT x.wait, x.at FROM factory.issue_events x
    WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
  ) e ON true
  WHERE i.state = 'waiting' AND i.wait_reason = 'dependency'
), added AS (
  INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
  SELECT w.issue_id, w.after_issue, 'after', w.at
  FROM waits w JOIN factory.issues b ON b.id = w.after_issue
  ON CONFLICT DO NOTHING RETURNING issue_id, after_issue, created_at
)
INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
SELECT issue_id, after_issue, 'after', 'added', 'defer', 'lead', created_at FROM added;
