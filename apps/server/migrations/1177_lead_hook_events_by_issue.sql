-- Every dollar figure looks up the Claude sessions the hooks of an Issue's leads reported, and no index covered it: each
-- lookup read the whole table. (One transaction under the migration lock, so no CONCURRENTLY.)
CREATE INDEX lead_hook_events_by_issue ON factory.lead_hook_events (issue_id, attempt);
