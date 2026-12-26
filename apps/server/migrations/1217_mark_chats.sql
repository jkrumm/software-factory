-- Issue 11592 (plan row tk-send-marks): a sent mark of a product with chats goes to a chat as one message of the kind
-- marks, and keeps which. Expand only.
ALTER TABLE factory.marks ADD COLUMN thread integer REFERENCES factory.threads (thread);
ALTER TABLE factory.marks ADD COLUMN thread_message bigint REFERENCES factory.thread_messages (n);
