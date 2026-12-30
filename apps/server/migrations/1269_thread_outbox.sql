-- Issue 13353 (plan row hi-outbox): what of a chat goes back to Iris as a post. Expand only (rollback: DROP both tables;
-- the release before reads neither).

-- One row for each answer and question of a chat, and one for a message of his that is held.
CREATE TABLE factory.thread_outbox (
  -- thread:<n>, or thread:<n>:stuck: Iris's key of the post, so a repeat is the same post
  key text PRIMARY KEY,
  message bigint NOT NULL REFERENCES factory.thread_messages (n) ON DELETE CASCADE,
  stuck boolean NOT NULL,
  -- it is never sent in his quiet hours
  by_day boolean NOT NULL,
  -- the post as first built: a retry sends the same. NULL: nothing goes to Iris
  body jsonb,
  stored_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  -- sent, read, over, refused or none (domains/threads/outbox.ts); NULL: it is still to be sent
  outcome text,
  settled_at timestamptz,
  -- the conversation Iris put it in
  conversation_id text
);
CREATE INDEX thread_outbox_by_message ON factory.thread_outbox (message);
CREATE INDEX thread_outbox_waiting ON factory.thread_outbox (due_at) WHERE outcome IS NULL;

-- Whether Iris knows a message's id as a memo: asked once.
CREATE TABLE factory.thread_memos (
  id text PRIMARY KEY,
  known boolean NOT NULL,
  asked_at timestamptz NOT NULL
);
