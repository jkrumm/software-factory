-- What a green is changed, so the derived rows are written again. Thirteen days, not the fourteen the host loop writes back: a
-- row deleted here is then still inside its window at the first pass. Older rows stay.
DELETE FROM factory.way_time WHERE closed_at >= now() - interval '13 days';
