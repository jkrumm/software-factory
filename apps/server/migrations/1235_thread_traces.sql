-- Plan row tk-ask-owner: a trace of the factory in a chat (kind note) keeps what its line is about, so a read can say what
-- became of it. Expand only (rollback: DELETE FROM factory.thread_messages WHERE kind = 'note'; the release before reads
-- no such kind).

ALTER TABLE factory.thread_messages ADD COLUMN trace jsonb;

-- A message taken back before the agent took it is gone: the Console's stream hears that too.
CREATE FUNCTION factory.changes_thread_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM factory.note_change('thread', NULL, 'moved', jsonb_build_object('thread', OLD.thread, 'n', OLD.n));
  RETURN NULL;
END $$;
CREATE TRIGGER changes_thread_messages_gone AFTER DELETE ON factory.thread_messages
  FOR EACH ROW EXECUTE FUNCTION factory.changes_thread_gone();
