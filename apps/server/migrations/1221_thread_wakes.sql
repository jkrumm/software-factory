-- Issue 11727 (plan row tk-plan-ends): the agent of a chat wakes when a plan it holds ends or stops, and by the clock.
-- Expand only.

-- What the pass last saw of the plan: over, stopped or other; null: never looked. A message is made when it changes to
-- over or stopped. The plans held at this migration are marked `adopt`: what is already so then is seen, not told.
ALTER TABLE factory.thread_plans ADD COLUMN seen text;
UPDATE factory.thread_plans SET seen = 'adopt';

-- The clock of a chat, at most one; a new one replaces it, its end deletes it.
CREATE TABLE factory.thread_rhythms (
  thread integer PRIMARY KEY REFERENCES factory.threads (thread),
  -- minutes between two looks
  every_min integer NOT NULL,
  -- the last day it runs, in the host's zone
  until date NOT NULL,
  -- the hours it looks in, HH:MM; both or neither
  from_time text,
  to_time text,
  what text NOT NULL,
  made_at timestamptz NOT NULL,
  -- the time of the last look handled, stored or skipped
  last_slot timestamptz,
  -- the newest look stored: while it has no answer the next is skipped
  last_message bigint REFERENCES factory.thread_messages (n)
);
