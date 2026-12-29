-- Issue 12661 (plan row cl-fields-his): what the owner marks can be taken back. Expand only: the previous release ignores
-- the column and the tables, and the triggers only observe (rollback: DROP TRIGGER changes_* named here, DROP TABLE
-- factory.not_useful and factory.product_pins, DROP COLUMN factory.artifact_seen.unread_at, unread_by).

-- "Mark as new" of a document or collection: its seen row stays (his opens with it) and counts as absent until he reads it.
ALTER TABLE factory.artifact_seen ADD COLUMN unread_at timestamptz;
-- the document or collection whose mark set it, so that its Undo takes back that act alone
ALTER TABLE factory.artifact_seen ADD COLUMN unread_by text;

-- A result he called "not useful": an Issue (`issue_<n>`), a plan (`<project>/<plan>`) or a document, one row each.
CREATE TABLE factory.not_useful (
  subject text PRIMARY KEY,
  at timestamptz NOT NULL
);
CREATE TRIGGER changes_not_useful AFTER INSERT OR DELETE ON factory.not_useful
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('signal', 'useful');
CREATE TRIGGER changes_not_useful_again AFTER UPDATE ON factory.not_useful
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('signal', 'useful');

-- A product he pinned in the rail, by the product's key: the same on every device.
CREATE TABLE factory.product_pins (
  product text PRIMARY KEY,
  at timestamptz NOT NULL
);
CREATE TRIGGER changes_product_pins AFTER INSERT OR DELETE ON factory.product_pins
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('plan', 'pin');

-- A chat read, or marked as new again, says so to every open page: they trust the stream and no longer poll for it.
CREATE TRIGGER changes_threads_read AFTER UPDATE OF read_n ON factory.threads
  FOR EACH ROW WHEN (NEW.read_n IS DISTINCT FROM OLD.read_n) EXECUTE FUNCTION factory.changes_table('thread', 'chat');
