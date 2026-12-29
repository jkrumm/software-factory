-- The clock an End took off a chat, kept until the chat is open again so that the end can be taken back. Expand only.
ALTER TABLE factory.threads ADD COLUMN ended_rhythm jsonb;
