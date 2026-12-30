-- Issue 13418 (plan row hi-tell): how a message of Hermes came in ({by, memo, sentences, before, after, note}).
-- Expand only (rollback: DROP the column; the release before does not read it).
ALTER TABLE factory.thread_messages ADD COLUMN via jsonb;
