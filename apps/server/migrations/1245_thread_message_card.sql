-- Issue 12130 (plan row tk-agent-files): a message of a chat that shows a document or a shipped Issue names it, and its
-- title and state are read when the chat is. Expand only (rollback: DROP the column).

ALTER TABLE factory.thread_messages ADD COLUMN card text;
