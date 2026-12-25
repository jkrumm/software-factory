-- Issue 11549 (plan row tk-chat-notes): every chat has one page of notes, and its session keeps what it was told. Expand only.

-- A version is never changed: a write is the next one.
CREATE TABLE factory.thread_notes (
  thread integer NOT NULL REFERENCES factory.threads (thread),
  version integer NOT NULL,
  -- Markdown, at most 8,000 characters (the domain holds the limit)
  text text NOT NULL,
  -- thread, owner or factory
  author text NOT NULL,
  -- the live session that wrote it, and the newest message of the chat then
  session bigint REFERENCES factory.thread_sessions (id),
  message bigint REFERENCES factory.thread_messages (n),
  at timestamptz NOT NULL,
  PRIMARY KEY (thread, version)
);

-- "What it was told": the whole page printed to this session, and what its later takes are compared with.
ALTER TABLE factory.thread_sessions
  ADD COLUMN told text,
  ADD COLUMN told_at timestamptz,
  ADD COLUMN told_marks jsonb,
  -- the newest version of the notes the session was shown (a take, a read, a refused write): the base of its next write
  ADD COLUMN notes_seen integer NOT NULL DEFAULT 0;
