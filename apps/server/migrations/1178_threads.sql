-- Issue 11345 (plan row tk-record): the conversation of the owner with a product, message by message. Expand only. Facts
-- are stored, state is derived: a message is received until the agent takes it, reading until it is answered; no column
-- holds the state and none keeps a word-list CHECK (1099_drop_enum_checks.sql): the contract parses every write.

CREATE TABLE factory.thread_messages (
  -- the order of the conversation: one writer a product at a time (thread-store.ts), so it is the order of commit too
  n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- made by the sender: a send that is repeated stores one message
  id text NOT NULL UNIQUE,
  -- the product's slug
  product text NOT NULL,
  -- the plan the message names, if any
  plan text,
  -- by which way it came: owner, host, thread, factory or probe. Only owner is his word
  author text NOT NULL,
  -- message, answer, question, news or marks
  kind text NOT NULL,
  -- the message an answer or a question is about
  to_n bigint REFERENCES factory.thread_messages (n),
  text text NOT NULL,
  source_sha text,
  held_why text,
  stored_at timestamptz NOT NULL,
  -- when the line pointing at it was typed into the product's session
  typed_at timestamptz,
  -- when the agent took it: its receipt
  taken_at timestamptz,
  answered_at timestamptz
);

CREATE INDEX thread_messages_by_product ON factory.thread_messages (product, n);
-- one answer a message
CREATE UNIQUE INDEX thread_messages_one_answer ON factory.thread_messages (to_n) WHERE kind = 'answer';

-- The session that holds a product's conversation, one row a product. Read by nothing yet.
CREATE TABLE factory.thread_sessions (
  -- thread-<product>
  key text PRIMARY KEY,
  product text NOT NULL UNIQUE,
  started_at timestamptz,
  ended_at timestamptz,
  context_at timestamptz,
  last_hook text,
  last_hook_at timestamptz,
  background boolean NOT NULL DEFAULT false,
  transcript text,
  walled_at timestamptz,
  state jsonb NOT NULL DEFAULT '{}',
  state_at timestamptz
);

-- The Console's stream: the product and the number of the message, never its text.
CREATE FUNCTION factory.changes_thread() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM factory.note_change('thread', NULL, CASE WHEN TG_OP = 'INSERT' THEN 'stored' ELSE 'moved' END,
    jsonb_build_object('product', NEW.product, 'n', NEW.n));
  RETURN NULL;
END $$;
CREATE TRIGGER changes_thread_messages AFTER INSERT OR UPDATE ON factory.thread_messages
  FOR EACH ROW EXECUTE FUNCTION factory.changes_thread();
