-- Issue 11858 (plan row tk-chat-now): the read of a chat says what its agent is at, so a change of a session moves the
-- page. Expand only (rollback: DROP the two triggers and the index). A new picture of the screen makes no change.

CREATE FUNCTION factory.changes_thread_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM factory.note_change('thread', NULL, 'agent', jsonb_build_object('thread', NEW.thread));
  RETURN NULL;
END $$;
CREATE TRIGGER changes_thread_sessions_new AFTER INSERT ON factory.thread_sessions
  FOR EACH ROW EXECUTE FUNCTION factory.changes_thread_session();
CREATE TRIGGER changes_thread_sessions AFTER UPDATE ON factory.thread_sessions
  FOR EACH ROW WHEN (
    (OLD.started_at, OLD.address, OLD.last_hook, OLD.last_hook_at, OLD.background, OLD.ended_at)
    IS DISTINCT FROM (NEW.started_at, NEW.address, NEW.last_hook, NEW.last_hook_at, NEW.background, NEW.ended_at))
  EXECUTE FUNCTION factory.changes_thread_session();

-- the acts of one page: those of its messages, and the agent's own in its time
CREATE INDEX thread_acts_by_message ON factory.thread_acts (thread, message, at);
