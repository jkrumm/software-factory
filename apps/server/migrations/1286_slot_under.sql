-- the row of the slot run whose command made a slot call: that holder takes no place while the call's row lives
ALTER TABLE factory.capacity_slots ADD COLUMN under_id text;
