-- Issue 13294 (plan row dn-opened): when the owner last read a chat, set by the read mark; the rail keeps a chat he opened
-- in the last 24 hours. The stream says it too, or an open that reads nothing new would reach no other page. Expand only
-- (rollback: DROP TRIGGER changes_threads_read_at; the column stays).

ALTER TABLE factory.threads ADD COLUMN read_at timestamptz;

CREATE TRIGGER changes_threads_read_at AFTER UPDATE OF read_at ON factory.threads
  FOR EACH ROW WHEN (OLD.read_at IS DISTINCT FROM NEW.read_at AND OLD.read_n IS NOT DISTINCT FROM NEW.read_n)
  EXECUTE FUNCTION factory.changes_table('thread', 'read');
