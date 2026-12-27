-- Issue 11844: contract step of 1224. thread_messages_unanswered serves every query of the open messages, so the old index
-- of 1203 only costs writes.
DROP INDEX factory.thread_messages_open;
