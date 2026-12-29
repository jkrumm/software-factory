-- Issue 12626: what a click stores and another page shows says so on the change stream. The Console no longer polls
-- these lists while the stream is on time, so a chat read on one page kept its dot on the next for minutes. Expand only
-- (rollback: DROP TRIGGER changes_threads_read, changes_looked, changes_looked_moved).

CREATE TRIGGER changes_threads_read AFTER UPDATE OF read_n ON factory.threads
  FOR EACH ROW WHEN (OLD.read_n IS DISTINCT FROM NEW.read_n) EXECUTE FUNCTION factory.changes_table('thread', 'read');
CREATE TRIGGER changes_looked AFTER INSERT ON factory.looked
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('signal', 'looked');
CREATE TRIGGER changes_looked_moved AFTER UPDATE ON factory.looked
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('signal', 'looked');
