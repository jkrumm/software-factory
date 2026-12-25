-- A green that counted from a quick workflow's pass is written again from the head's last run.
-- Older rows are not written again, so they stay.
DELETE FROM factory.way_time WHERE lost ? 'no_answer' AND closed_at >= now() - interval '14 days';
