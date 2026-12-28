-- Issue 12618 (plan row cl-chat-work): what an agent of a chat files stands in the chat's work at once. The act is stored
-- after the Issue's own events, so the Console's stream hears of the act too. Expand only (rollback: DROP TRIGGER
-- changes_thread_acts ON factory.thread_acts).

CREATE FUNCTION factory.changes_thread_act() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM factory.note_change('thread', NULL, 'work', jsonb_build_object('thread', NEW.thread));
  RETURN NULL;
END $$;
CREATE TRIGGER changes_thread_acts AFTER INSERT ON factory.thread_acts
  FOR EACH ROW EXECUTE FUNCTION factory.changes_thread_act();
