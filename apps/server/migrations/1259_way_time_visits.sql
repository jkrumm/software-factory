-- The seconds of each visit to a station, for what a visit usually takes (the time at a station is since it last arrived
-- there). Expand only. The rows of the last 13 days are written again by the host loop, which fills the column.
ALTER TABLE factory.way_time ADD COLUMN visits jsonb;
DELETE FROM factory.way_time WHERE closed_at >= now() - interval '13 days';
