-- Issue 11550 (plan row tk-thread-runner): the runner of a chat writes the session's row before it starts the terminal and
-- the address after, so a row without one is a start nobody saw the end of. Expand only.
ALTER TABLE factory.thread_sessions ADD COLUMN address text;

-- What the runner looks for every two seconds: the messages to an agent that have no answer.
CREATE INDEX thread_messages_open ON factory.thread_messages (thread, n)
  WHERE answered_at IS NULL AND kind IN ('message', 'marks');
