-- When a shipped version was first seen live: by the ship's own proof, by a watch's deployed-version check, or (where
-- the deploy cannot be proven to hold the change) by a green verify. All null where nothing has seen it. No backfill.
ALTER TABLE factory.quality_ships ADD COLUMN live_seen_at timestamptz;
ALTER TABLE factory.quality_ships ADD COLUMN live_seen_by text;
ALTER TABLE factory.quality_ships ADD COLUMN live_commit text;
