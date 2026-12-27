-- The first quiet minute since the slot aim's last trouble (NL99, domains/capacity/slot-aim.ts): from five minutes after
-- it the aim climbs one slot a minute. A climb restarts quiet_since, so it cannot say this. Null: not quiet.
ALTER TABLE factory.slot_aim ADD COLUMN calm_since timestamptz;
