-- A chat that ended by itself stays in the rail until the owner puts it away: when he did. Older than the end it
-- stands for nothing, so a chat that opens again and ends again is listed again.
ALTER TABLE factory.threads ADD COLUMN put_away_at timestamptz;

CREATE TRIGGER changes_threads_put_away AFTER UPDATE OF put_away_at ON factory.threads FOR EACH ROW
WHEN (OLD.put_away_at IS DISTINCT FROM NEW.put_away_at) EXECUTE FUNCTION factory.changes_table('thread', 'chat');

-- What ended before 2026-12-31 counts as put away, so the rail is not flooded on the first load.
UPDATE factory.threads SET put_away_at = ended_at WHERE ended_at < '2026-12-31T00:00:00Z';
