-- Issue 12182 (plan row tk-result-mark): the places of a picture a message points at, with his words. Expand only
-- (rollback: DROP the column).

ALTER TABLE factory.thread_messages ADD COLUMN points jsonb;
