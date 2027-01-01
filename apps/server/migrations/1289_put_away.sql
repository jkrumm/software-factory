-- A chat that ended by itself stays in the rail until the owner puts it away: when he did. Older than the end it
-- stands for nothing, so a chat that opens again and ends again is listed again.
ALTER TABLE factory.threads ADD COLUMN put_away_at timestamptz;

-- What ended before 2026-12-31 counts as put away, so the rail is not flooded on the first load.
UPDATE factory.threads SET put_away_at = ended_at WHERE ended_at < '2026-12-31T00:00:00Z';
