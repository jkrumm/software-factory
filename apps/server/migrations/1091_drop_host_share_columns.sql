-- Contract step of 1090_host_share_function.sql: the release that shipped it neither reads nor writes these two columns,
-- so a rollback to it starts and runs on the schema without them. Every row retained since the 14-day prune passed
-- 2026-11-16 carries the amounts of 1044_host_bytes.sql, from which `factory.share_pct` derives both shares.
-- (`slot_shadow.swap_used_pct` is another table's reading and stays.)
ALTER TABLE factory.host_samples DROP COLUMN memory_used_pct;
ALTER TABLE factory.host_samples DROP COLUMN swap_used_pct;
