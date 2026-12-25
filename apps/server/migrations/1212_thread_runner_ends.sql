-- Issue 11576 (plan row tk-runner-ends): what the runner of a chat keeps to know when its agent is quiet, stuck or gone,
-- on the session's row so a restart of the server starts no count anew. Expand only.
ALTER TABLE factory.thread_sessions
  -- the number of the start for the messages that waited when it was made (`thread retry` sets it back to 0)
  ADD COLUMN tries integer NOT NULL DEFAULT 0,
  -- a hash of what the screen last showed, and when it was first seen
  ADD COLUMN screen_seen text,
  ADD COLUMN screen_at timestamptz,
  -- lines typed since the last answer
  ADD COLUMN typings integer NOT NULL DEFAULT 0,
  -- `continue` sent for an API error since the last answer, and when the last one was
  ADD COLUMN resumes integer NOT NULL DEFAULT 0,
  ADD COLUMN resumed_at timestamptz;
