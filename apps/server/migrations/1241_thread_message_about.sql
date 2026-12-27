-- Issue 12131 (plan row tk-ask-chip): what a message of a chat is about, as the chips the owner put into it.
-- Expand only (rollback: DROP the column).

ALTER TABLE factory.thread_messages ADD COLUMN about jsonb;
