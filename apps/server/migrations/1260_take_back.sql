-- Issue 12661 (plan row cl-fields-his): what the owner marks can be taken back. Expand only: the previous release ignores
-- the tables and the view, and the triggers only observe (rollback: DROP VIEW factory.artifact_standing, DROP TABLE
-- factory.marked_new, factory.not_useful and factory.product_pins, DROP TRIGGER changes_threads_read).

-- "Mark as new" of a document or collection: one row per subject and act, so a page with no seen row can be marked too,
-- and an Undo takes back its own act alone. A seen mark under one counts as absent; reading the subject ends them all.
CREATE TABLE factory.marked_new (
  subject_id text NOT NULL,
  -- the document or collection whose mark it is
  marked_by text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (subject_id, marked_by)
);
CREATE VIEW factory.artifact_standing AS
  SELECT s.* FROM factory.artifact_seen s
  WHERE NOT EXISTS (SELECT 1 FROM factory.marked_new m WHERE m.subject_id = s.subject_id);
CREATE TRIGGER changes_marked_new AFTER INSERT OR DELETE ON factory.marked_new
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('artifact', 'seen');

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
