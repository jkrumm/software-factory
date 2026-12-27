-- Issue 12032 (plan row tk-ask-options): a question of the agent gives answers to tap, and a tapped answer names its
-- question. Expand only (rollback: DROP the two columns).

ALTER TABLE factory.thread_messages ADD COLUMN options jsonb;
ALTER TABLE factory.thread_messages ADD COLUMN answers_n bigint;
