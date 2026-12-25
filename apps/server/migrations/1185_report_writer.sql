-- A document keeps the session that wrote it and the plans it names.
-- `filer` is what notes store of their caller: the session and the folder's base name. Null for a revision the factory
-- wrote or a call that said no caller, and for every revision before this one.
ALTER TABLE factory.artifact_revisions ADD COLUMN filer jsonb;

-- The plans (<project>/<plan>) a document belongs to, and how each was found. A plan the server does not know is kept too.
CREATE TABLE factory.artifact_plans (
  artifact_id text        NOT NULL REFERENCES factory.artifacts (id),
  plan        text        NOT NULL,
  how         text        NOT NULL,
  at          timestamptz NOT NULL,
  PRIMARY KEY (artifact_id, plan, how)
);

-- Which session landed which plan row (`factory plan put`): how a later step finds the plan of a session's documents.
CREATE TABLE factory.plan_landings (
  plan    text        NOT NULL,
  key     text        NOT NULL,
  session text        NOT NULL,
  at      timestamptz NOT NULL
);
CREATE INDEX plan_landings_by_session ON factory.plan_landings (session, at);

-- A session is looked up by Claude's own id too: a lead's Report without an Issue is linked to the lead's Issue.
CREATE INDEX lead_hook_events_by_claude_session ON factory.lead_hook_events ((payload->>'claudeSessionId'), at);
