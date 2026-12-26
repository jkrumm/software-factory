-- Issue 11503 (plan row tk-agent-events): what an agent said and did, folded from its live file (`app/session-events.ts`): one
-- row a sentence, one a finished stretch of work, one a helper that ended, one a compaction. Never one a call and never a
-- tool's answer. Kept 30 days after a lead's Issue closed, 90 days for a chat. Expand only: the previous release reads neither
-- table (rollback: DROP both).

CREATE TABLE factory.session_story (
  -- the order the entries were stored in, and the cursor of `?after=`
  n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- the session's name: lead-<issue>-<attempt> or thread-<number>
  session text NOT NULL,
  -- the lead's Issue; null for the agent of a chat
  issue_id text REFERENCES factory.issues (id),
  -- made of Claude Code's own ids: a file read again stores nothing twice
  key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sentence', 'stretch', 'helper', 'compaction')),
  from_at timestamptz NOT NULL,
  to_at timestamptz NOT NULL,
  -- the sentence, or the helper's title
  text text,
  work text CHECK (work IN ('reading', 'changing', 'checking', 'reviewing', 'landing')),
  count integer NOT NULL DEFAULT 0,
  -- the files or commands behind a stretch, and whether there were more than are kept
  names text[] NOT NULL DEFAULT '{}',
  names_cut boolean NOT NULL DEFAULT false,
  -- the helper that started this one
  parent text,
  UNIQUE (session, key),
  CHECK (to_at >= from_at),
  CHECK ((kind = 'stretch') = (work IS NOT NULL)),
  CHECK ((kind IN ('sentence', 'helper')) = (text IS NOT NULL))
);

CREATE INDEX session_story_by_session ON factory.session_story (session, n);

-- How far a live session's file is read and what is open there, so a restart goes on where the last server stopped. The row
-- goes with the file.
CREATE TABLE factory.session_story_cursors (
  session text PRIMARY KEY,
  -- which file: a resumed lead's is another one under the same name
  file text NOT NULL,
  -- the first byte not yet folded
  read_to bigint NOT NULL,
  state jsonb NOT NULL
);
