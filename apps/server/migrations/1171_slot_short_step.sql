-- A slot granted to a step learned to be short (`isShortStep`): it paces no other grant, and at most two are held.
ALTER TABLE factory.capacity_slots ADD COLUMN short_step boolean NOT NULL DEFAULT false;
