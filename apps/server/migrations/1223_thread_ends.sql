-- Issue 11768 (plan row tk-chat-ends): a chat ends by itself, and can be split, joined and moved. Expand only: the
-- previous release reads none of these (rollback: DROP the columns).

ALTER TABLE factory.threads
  -- the chat this one was joined into, since when, and what moved (for the hour it can be put back)
  ADD COLUMN joined_into integer REFERENCES factory.threads (thread),
  ADD COLUMN joined_at timestamptz,
  ADD COLUMN joined_moved jsonb,
  -- when it was last opened again: its quiet days count from there
  ADD COLUMN reopened_at timestamptz;

-- Where a message that was moved, passed on or split off came from: the chat, and for a copy the message it copies.
ALTER TABLE factory.thread_messages
  ADD COLUMN from_thread integer REFERENCES factory.threads (thread),
  ADD COLUMN from_n bigint REFERENCES factory.thread_messages (n);
CREATE INDEX thread_messages_by_origin ON factory.thread_messages (from_n) WHERE from_n IS NOT NULL;
