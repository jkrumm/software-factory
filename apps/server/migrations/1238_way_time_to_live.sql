-- A change's time up to when it was first seen live, beside its whole life: Delivery's "worked" counts only what ran before
-- live. The rows of the last 13 days are written again by the pass, which fills the column.
ALTER TABLE factory.way_time ADD COLUMN seconds_to_live jsonb;
DELETE FROM factory.way_time WHERE closed_at >= now() - interval '13 days';
