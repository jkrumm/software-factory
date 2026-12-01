-- The slot aim has no static ceiling, so a minute of it has none to record: `live_max` stays for the rows already there
-- and a rollback, and takes null from now on.
ALTER TABLE factory.slot_shadow ALTER COLUMN live_max DROP NOT NULL;
