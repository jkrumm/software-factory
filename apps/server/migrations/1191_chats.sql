-- Issue 11504 (plan row tk-chat-store): a chat (a thread, in code) belongs to one undertaking. A product has many chats, a
-- chat has many sessions one after the other and holds any number of plans. It drops and adds columns and moves nothing: it
-- relies on both old tables being empty, since no product was ever on (FACTORY_THREADS was unset). With a message stored,
-- the NOT NULL column without a default fails the migration, so no message is lost.

CREATE TABLE factory.threads (
  -- the chat's number: /chats/12, the actor thread:12, the terminal key thread-12
  thread integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- the id of its first message, made by the sender: a chat that is made again is the same chat
  made_id text NOT NULL UNIQUE,
  -- null until it is named
  title text,
  -- the slug of its home product; null: a chat over several products
  product text,
  -- the slug of every product it touches, the home one included
  products text[] NOT NULL DEFAULT '{}',
  made_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_why text,
  end_words text,
  pinned_at timestamptz,
  -- the newest message the owner has read
  read_n bigint NOT NULL DEFAULT 0
);

-- drops the index thread_messages_by_product with it
ALTER TABLE factory.thread_messages DROP COLUMN product;
ALTER TABLE factory.thread_messages ADD COLUMN thread integer NOT NULL REFERENCES factory.threads (thread);
CREATE INDEX thread_messages_by_thread ON factory.thread_messages (thread, n);

-- The sessions of a chat, one after the other. Read by nothing yet.
DROP TABLE factory.thread_sessions;
CREATE TABLE factory.thread_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread integer NOT NULL REFERENCES factory.threads (thread),
  -- thread-<number>: the terminal's key, the same for every session of the chat
  key text NOT NULL,
  account text,
  host text,
  started_at timestamptz,
  ended_at timestamptz,
  end_why text,
  context_at timestamptz,
  last_hook text,
  last_hook_at timestamptz,
  background boolean NOT NULL DEFAULT false,
  transcript text,
  walled_at timestamptz,
  state jsonb NOT NULL DEFAULT '{}',
  state_at timestamptz
);
CREATE INDEX thread_sessions_by_thread ON factory.thread_sessions (thread, id);
-- one live session a chat
CREATE UNIQUE INDEX thread_sessions_live ON factory.thread_sessions (thread) WHERE ended_at IS NULL;

-- The plans a chat holds or held. Read by nothing yet.
CREATE TABLE factory.thread_plans (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread integer NOT NULL REFERENCES factory.threads (thread),
  -- the project whose repo has the plan, and the plan's key in it
  project text NOT NULL,
  plan text NOT NULL,
  since timestamptz NOT NULL,
  until timestamptz
);
CREATE INDEX thread_plans_by_thread ON factory.thread_plans (thread);
-- a plan is held by one chat at a time
CREATE UNIQUE INDEX thread_plans_held ON factory.thread_plans (project, plan) WHERE until IS NULL;

-- The Console's stream: the number of the chat and of the message, never its text.
CREATE OR REPLACE FUNCTION factory.changes_thread() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM factory.note_change('thread', NULL, CASE WHEN TG_OP = 'INSERT' THEN 'stored' ELSE 'moved' END,
    jsonb_build_object('thread', NEW.thread, 'n', NEW.n));
  RETURN NULL;
END $$;
