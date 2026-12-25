-- Issue 11535 (plan row tk-thread-acts): what the agent of a chat did, each act with the message of the owner it follows,
-- or as its own idea (message null). Expand only. The target's title and state are read at the read, never stored.

CREATE TABLE factory.thread_acts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread integer NOT NULL REFERENCES factory.threads (thread),
  -- the operation id (issue.cancel), or plan.landed
  act text NOT NULL,
  -- what it acted on: an Issue, a plan at a commit, an artifact; empty when the act names nothing
  target text NOT NULL,
  -- the message of the owner in this chat it follows; null: the agent's own idea
  message bigint REFERENCES factory.thread_messages (n),
  -- a number the agent gave that is no message of the owner in this chat, and when a take told it
  wrong bigint,
  told_at timestamptz,
  detail jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL,
  -- the same call again is the same act
  CONSTRAINT thread_acts_once UNIQUE NULLS NOT DISTINCT (thread, act, target, message)
);
