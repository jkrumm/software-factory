-- A step a serving step host could run: it counts toward FACTORY_SLOTS_MAX on the mini and not in the mini's test line.
ALTER TABLE factory.capacity_slots ADD COLUMN may_leave boolean NOT NULL DEFAULT false;
