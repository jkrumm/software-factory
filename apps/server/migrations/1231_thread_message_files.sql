-- Issue 12034 (plan row tk-files-page): the pictures a message of a chat names, as the sha256 of each. Expand only
-- (rollback: DROP the column).

ALTER TABLE factory.thread_messages ADD COLUMN files jsonb;
